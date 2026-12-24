/**
 * The home page dashboard's Bitbucket Cloud pull requests and default-branch
 * Pipelines, through its REST API. Server only: the token never reaches the
 * browser.
 *
 * Bitbucket has no search across repositories, so everything is asked per
 * workspace and repository: the configured ones and the ones the user works
 * in (harness-work.js). A configured repository that can't be read is an
 * error; one that only a session names is skipped.
 */
const BITBUCKET_API_URL = "https://api.bitbucket.org/2.0";
const BITBUCKET_HOST = "bitbucket.org";

const PAGE_LENGTH = 50;
const FAILED_RESULTS = new Set(["FAILED", "ERROR"]);
const UNREADABLE = new Set([403, 404]);
const NOT_FOUND = new Set([404]);

const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;
const PULL_REQUEST = /^([\w.-]+\/[\w.-]+)#(\d+)$/;

/** `get(path, params, what)`: a Bitbucket API path's JSON, rejecting with a `status` on an error. */
const bitbucketClient = ({
  email,
  apiToken,
  apiUrl = BITBUCKET_API_URL,
  fetch: fetchImpl = fetch,
}) => {
  const base = apiUrl.replace(/\/$/, "");
  const headers = {
    accept: "application/json",
    authorization: `Basic ${btoa(`${email}:${apiToken}`)}`,
  };
  return async (path, params, what) => {
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(params)) {
      url.searchParams.set(name, String(value));
    }
    const response = await fetchImpl(url, { headers });
    if (!response.ok) {
      throw Object.assign(new Error(`Bitbucket answered ${response.status} for ${what}`), {
        status: response.status,
      });
    }
    return response.json();
  };
};

/** `load()`'s answer, or `fallback` when it fails with one of `statuses`. */
const ifReadable = async (load, fallback, statuses = UNREADABLE) => {
  try {
    return await load();
  } catch (error) {
    if (statuses.has(error?.status)) {
      return fallback;
    }
    throw error;
  }
};

/** Every page of a list, up to `maxPages`. */
const allPages = async (get, path, params, what, maxPages = 4) => {
  const values = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const body = await get(path, { ...params, pagelen: PAGE_LENGTH, page }, what);
    values.push(...(body.values ?? []));
    if (!body.next) {
      break;
    }
  }
  return values;
};

/** The repositories to ask for, `{ repo, configured }`, the configured first. */
const repositoriesOf = ({ repositories, work, maxRepos }) => {
  const configured = new Set((repositories ?? []).map((repo) => repo.trim()));
  const worked = (work?.repos ?? [])
    .filter((entry) => entry?.host === BITBUCKET_HOST)
    .map((entry) => entry.repo);
  return [...new Set([...configured, ...worked])]
    .filter((repo) => REPOSITORY.test(repo))
    .slice(0, maxRepos)
    .map((repo) => ({ repo, configured: configured.has(repo) }));
};

/** The UUID of the user the API token belongs to (`GET /user`). */
const fetchBitbucketUser = async (options) => {
  const { uuid } = await bitbucketClient(options)("/user", {}, "the user");
  if (typeof uuid !== "string" || uuid === "") {
    throw new Error("Bitbucket returned no user id");
  }
  return uuid;
};

/** A commit's build statuses as the view model's `checks`. */
const checksOf = (statuses) => {
  const states = new Set(statuses.map((status) => status?.state));
  if (states.has("FAILED") || states.has("STOPPED")) {
    return "failing";
  }
  if (states.has("INPROGRESS")) {
    return "pending";
  }
  return states.has("SUCCESSFUL") ? "passing" : "none";
};

/** When the first of the failing builds failed. */
const failingSince = (statuses) =>
  statuses
    .filter((status) => status?.state === "FAILED" || status?.state === "STOPPED")
    .map((status) => status.updated_on)
    .filter(Boolean)
    .toSorted()[0];

const reviewOf = (reviewers, participants) => {
  const states = new Set(participants.map((participant) => participant?.state));
  if (states.has("changes_requested")) {
    return "changes_requested";
  }
  if (states.has("approved")) {
    return "approved";
  }
  return reviewers.length > 0 ? "review_required" : "none";
};

/** A REST pull request in `repo` as a dashboard work item (`kind: "pr"`), without its checks. */
const normalizeBitbucketPullRequest = (pr, repo) => {
  const open = pr.state === "OPEN";
  const reviewers = (pr.reviewers ?? []).map((user) => user?.uuid).filter(Boolean);
  const participants = pr.participants ?? [];
  // Bitbucket keeps a reviewer on the PR after they answered; the view model
  // only wants the ones whose review is still awaited.
  const answered = new Set(
    participants
      .filter((participant) => participant?.state)
      .map((participant) => participant.user?.uuid)
  );
  return {
    id: `bitbucket:pr:${repo}#${pr.id}`,
    kind: "pr",
    source: "bitbucket",
    sourceLabel: "Bitbucket",
    identifier: `${repo}#${pr.id}`,
    title: pr.title,
    url: pr.links?.html?.href ?? `https://${BITBUCKET_HOST}/${repo}/pull-requests/${pr.id}`,
    state: open ? (pr.draft ? "Draft" : "Open") : pr.state === "MERGED" ? "Merged" : "Closed",
    // "closed" for declined and superseded.
    stateType: open ? "open" : pr.state === "MERGED" ? "merged" : "closed",
    draft: pr.draft === true,
    author: pr.author?.uuid ?? undefined,
    assignees: [],
    reviewRequestedFrom: reviewers.filter((uuid) => !answered.has(uuid)),
    review: reviewOf(reviewers, participants),
    checks: "none",
    headSha: pr.source?.commit?.hash,
    detail: repo,
    updatedAt: pr.updated_on,
  };
};

/**
 * The dashboard's Bitbucket PRs as work items, each once: `user`'s (a UUID)
 * open PRs in the workspaces of the repositories, the repositories' open
 * PRs, which include the ones `user` reviews, and the harness's own, up to
 * `maxHarnessPrs`. Only the open PRs `user` wrote or has to review get their
 * `checks`: each takes a request, and the dashboard shows no others.
 */
const fetchBitbucketPullRequests = async ({
  repositories,
  work,
  user,
  maxRepos = 10,
  maxHarnessPrs = 20,
  ...options
}) => {
  const get = bitbucketClient(options);
  const repos = repositoriesOf({ repositories, work, maxRepos });
  // Lists leave the reviewers and their answers out unless asked.
  const params = { state: "OPEN", fields: "+values.reviewers,+values.participants" };
  const list = (path, what, configured) => {
    const load = () => allPages(get, path, params, what);
    return configured ? load() : ifReadable(load, []);
  };
  const workspaces = new Map();
  for (const { repo, configured } of repos) {
    const [workspace] = repo.split("/");
    workspaces.set(workspace, configured || workspaces.get(workspace) === true);
  }
  const harnessPrs = (work?.items ?? [])
    .filter((item) => item?.source === "bitbucket" && item.kind === "pr")
    .map((item) => item.identifier.match(PULL_REQUEST))
    .filter(Boolean)
    .slice(0, maxHarnessPrs);
  const found = await Promise.all([
    ...(user
      ? [...workspaces].map(([workspace, configured]) =>
          list(
            `/workspaces/${workspace}/pullrequests/${encodeURIComponent(user)}`,
            `your pull requests in ${workspace}`,
            configured
          )
        )
      : []),
    ...repos.map(({ repo, configured }) =>
      list(`/repositories/${repo}/pullrequests`, `pull requests in ${repo}`, configured)
    ),
    ...harnessPrs.map(([identifier, repo, number]) =>
      ifReadable(
        async () => [await get(`/repositories/${repo}/pullrequests/${number}`, {}, identifier)],
        []
      )
    ),
  ]);
  const byId = new Map();
  for (const pr of found.flat()) {
    const repo = pr?.destination?.repository?.full_name;
    if (repo && pr.id !== undefined) {
      const item = normalizeBitbucketPullRequest(pr, repo);
      byId.set(item.id, { item, source: pr.source?.repository?.full_name ?? repo });
    }
  }
  return Promise.all(
    [...byId.values()].map(async ({ item, source }) => {
      const shown = user && (item.author === user || item.reviewRequestedFrom.includes(user));
      if (!shown || item.stateType !== "open" || !item.headSha) {
        return item;
      }
      // The builds of a fork's commit are in the fork, which may be private.
      const statuses = await ifReadable(
        () =>
          allPages(
            get,
            `/repositories/${source}/commit/${item.headSha}/statuses`,
            {},
            `the builds of ${item.identifier}`
          ),
        []
      );
      return { ...item, checks: checksOf(statuses), checksSince: failingSince(statuses) };
    })
  );
};

/** What a pipeline runs, e.g. `branches: main` or `custom: nightly`. */
const pipelineName = ({ target }) =>
  target?.selector?.pattern
    ? `${target.selector.type}: ${target.selector.pattern}`
    : (target?.selector?.type ?? "default");

/**
 * The failing default branch (`{ id, repo, branch, url, detail, updatedAt,
 * since }`) that `pipelines`, newest first, make of `branch`, or undefined
 * when the latest completed run of each pipeline passed. `url` is the most
 * recent failing run, `since` when its first failure in a row ended.
 */
const failingBitbucketBranch = ({ repo, branch, pipelines }) => {
  const runs = new Map();
  for (const pipeline of pipelines) {
    // A pull request's pipeline runs on a branch too, but isn't its CI.
    if (
      pipeline?.state?.name === "COMPLETED" &&
      pipeline.target?.type === "pipeline_ref_target" &&
      pipeline.target.ref_name === branch
    ) {
      const name = pipelineName(pipeline);
      runs.set(name, [...(runs.get(name) ?? []), pipeline]);
    }
  }
  const failed = (run) => FAILED_RESULTS.has(run.state.result?.name);
  const endedAt = (run) => run.completed_on ?? run.created_on;
  const failing = [...runs]
    .filter(([, list]) => failed(list[0]))
    .map(([name, list]) => {
      const passed = list.findIndex((run) => !failed(run));
      const first = passed === -1 ? list.at(-1) : list[passed - 1];
      return { name, latest: list[0], since: endedAt(first) };
    })
    .toSorted((a, b) => String(endedAt(b.latest)).localeCompare(String(endedAt(a.latest))));
  if (failing.length === 0) {
    return undefined;
  }
  const [{ latest }] = failing;
  return {
    id: `bitbucket:ci:${repo}`,
    repo,
    branch,
    url: `https://${BITBUCKET_HOST}/${repo}/pipelines/results/${latest.build_number}`,
    detail: failing.map(({ name }) => name).join(", "),
    updatedAt: endedAt(latest),
    since: failing.map(({ since }) => since).toSorted()[0],
  };
};

/** The failing main branches of the repositories, from each one's last 50 pipelines on it. */
const fetchBitbucketDefaultBranchCi = async ({ repositories, work, maxRepos = 10, ...options }) => {
  const get = bitbucketClient(options);
  const branches = await Promise.all(
    repositoriesOf({ repositories, work, maxRepos }).map(async ({ repo, configured }) => {
      const read = () => get(`/repositories/${repo}`, { fields: "mainbranch.name" }, repo);
      const repository = await (configured ? read() : ifReadable(read, undefined));
      const branch = repository?.mainbranch?.name;
      if (!branch) {
        return undefined;
      }
      const load = () =>
        get(
          `/repositories/${repo}/pipelines`,
          { "target.branch": branch, sort: "-created_on", pagelen: PAGE_LENGTH },
          `pipelines of ${repo}`
        );
      // A repository without Pipelines may answer 404.
      const pipelines = await ifReadable(load, undefined, configured ? NOT_FOUND : UNREADABLE);
      return failingBitbucketBranch({ repo, branch, pipelines: pipelines?.values ?? [] });
    })
  );
  return branches.filter(Boolean);
};

export {
  checksOf,
  failingBitbucketBranch,
  fetchBitbucketDefaultBranchCi,
  fetchBitbucketPullRequests,
  fetchBitbucketUser,
  normalizeBitbucketPullRequest,
};
