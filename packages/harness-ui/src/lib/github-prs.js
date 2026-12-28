/**
 * The home page dashboard's GitHub pull requests, through one GraphQL
 * request per page load. Server only: the token never reaches the browser.
 *
 * Which PRs: the user's open PRs (`author:<login>`), the open PRs requesting
 * their review (`review-requested:<login>`), the open PRs in the repos they
 * work in (`repo:` for each) and the PRs the harness created or touched
 * (harness-work.js's `pr` items on github.com, looked up by number).
 */
import { GITHUB_API_URL, githubHeaders } from "./github.js";

const PR_FIELDS = `
  number title url state updatedAt isDraft reviewDecision
  author { login }
  repository { nameWithOwner }
  reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } } } }
  commits(last: 1) {
    nodes {
      commit {
        oid
        committedDate
        statusCheckRollup { state }
        checkSuites(first: 30) {
          nodes {
            status
            conclusion
            workflowRun { pendingDeploymentRequests(first: 1) { totalCount } }
          }
        }
      }
    }
  }
`;

// Enough to know whether a PR is still open, cheap for hundreds of them.
const PR_STATE_FIELDS = `
  number title url state updatedAt isDraft
  author { login }
  repository { nameWithOwner }
`;

/** GraphQL's endpoint for a REST `apiUrl`, GitHub Enterprise's included. */
const graphqlUrl = (apiUrl) => {
  const base = apiUrl.replace(/\/$/, "");
  return base.endsWith("/api/v3") ? `${base.slice(0, -"/v3".length)}/graphql` : `${base}/graphql`;
};

/**
 * A head commit's `statusCheckRollup` (check runs and commit statuses
 * combined) as the view model's `checks`.
 */
const checksOf = (rollup) => {
  switch (rollup?.state) {
    case "FAILURE":
    case "ERROR":
      return "failing";
    case "PENDING":
    case "EXPECTED":
      return "pending";
    case "SUCCESS":
      return "passing";
    default:
      return "none";
  }
};

/**
 * Whether a workflow for the head commit waits for someone: a run waiting
 * (`status: WAITING`) or needing approval (`conclusion: ACTION_REQUIRED`,
 * e.g. a first-time contributor's), or a pending deployment review.
 */
const waitsOnManualStep = (suites) =>
  (suites ?? []).some(
    (suite) =>
      suite?.status === "WAITING" ||
      suite?.conclusion === "ACTION_REQUIRED" ||
      (suite?.workflowRun?.pendingDeploymentRequests?.totalCount ?? 0) > 0
  );

/**
 * A PR's `reviewDecision` as the view model's `review`: `approved`,
 * `changes_requested`, `review_required`, or `none` when the repo requires
 * no review (GitHub's `null`).
 */
const reviewOf = (decision) =>
  ["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"].includes(decision)
    ? decision.toLowerCase()
    : "none";

/** A GraphQL pull request as a dashboard work item (`kind: "pr"`). */
const normalizeGithubPullRequest = (pr) => {
  const repo = pr.repository.nameWithOwner;
  const commit = pr.commits?.nodes?.[0]?.commit;
  const state = String(pr.state ?? "OPEN").toLowerCase();
  return {
    id: `github:pr:${repo}#${pr.number}`,
    kind: "pr",
    source: "github",
    sourceLabel: "GitHub",
    identifier: `${repo}#${pr.number}`,
    title: pr.title,
    url: pr.url,
    state:
      state === "open" ? (pr.isDraft ? "Draft" : "Open") : state === "merged" ? "Merged" : "Closed",
    stateType: state,
    draft: pr.isDraft === true,
    author: pr.author?.login ?? undefined,
    assignees: [],
    reviewRequestedFrom: (pr.reviewRequests?.nodes ?? [])
      .map((node) => node?.requestedReviewer?.login)
      .filter(Boolean),
    review: reviewOf(pr.reviewDecision),
    checks: checksOf(commit?.statusCheckRollup),
    waitingOnManualStep: waitsOnManualStep(commit?.checkSuites?.nodes),
    headSha: commit?.oid,
    // When the head commit's checks started: how long they have failed.
    checksSince: commit?.committedDate ?? undefined,
    detail: repo,
    updatedAt: pr.updatedAt,
  };
};

const quote = (value) => JSON.stringify(String(value));

/** The one GraphQL query: searches and the harness's PRs as aliases. */
const pullRequestsQuery = ({ user, repos, harnessPrs, olderPrs, limit }) => {
  const searches = [];
  if (user) {
    searches.push(["mine", `is:pr is:open author:${user}`]);
    searches.push(["review", `is:pr is:open review-requested:${user}`]);
  }
  if (repos.length > 0) {
    searches.push(["repos", `is:pr is:open ${repos.map((repo) => `repo:${repo}`).join(" ")}`]);
  }
  const parts = searches.map(
    ([alias, query]) =>
      `${alias}: search(type: ISSUE, first: ${limit}, query: ${quote(query)}) { nodes { ... on PullRequest { ...pr } } }`
  );
  harnessPrs.forEach(({ owner, name, number }, index) => {
    parts.push(
      `harness${index}: repository(owner: ${quote(owner)}, name: ${quote(name)}) { pullRequest(number: ${number}) { ...pr } }`
    );
  });
  const older = new Map();
  for (const { owner, name, number } of olderPrs) {
    const repo = `owner: ${quote(owner)}, name: ${quote(name)}`;
    older.set(repo, [...(older.get(repo) ?? []), number]);
  }
  [...older].forEach(([repo, numbers], index) => {
    const lookups = numbers.map(
      (number) => `pr${number}: pullRequest(number: ${number}) { ...prState }`
    );
    parts.push(`older${index}: repository(${repo}) { ${lookups.join(" ")} }`);
  });
  if (parts.length === 0) {
    return undefined;
  }
  // GraphQL rejects a fragment that nothing uses.
  const fragments = [
    ...(searches.length + harnessPrs.length > 0
      ? [`fragment pr on PullRequest {${PR_FIELDS}}`]
      : []),
    ...(older.size > 0 ? [`fragment prState on PullRequest {${PR_STATE_FIELDS}}`] : []),
  ];
  return `query Dashboard {\n${parts.join("\n")}\n}\n${fragments.join("\n")}`;
};

/**
 * The dashboard's GitHub PRs as work items, each once. `user` is the
 * token's login, `work` harness-work.js's result; the repos are
 * `repositories` and `work.repos` on github.com, up to `maxRepos`, and the
 * harness's PRs up to `maxHarnessPrs` (the most recent first). The older
 * ones, up to `maxOlderPrs`, come without checks and reviews: a session
 * rarely records that its PR was merged, so GitHub tells which are closed.
 */
const fetchGithubPullRequests = async ({
  token,
  repositories,
  work,
  user,
  apiUrl = GITHUB_API_URL,
  fetch: fetchImpl = fetch,
  limit = 50,
  maxRepos = 10,
  maxHarnessPrs = 20,
  maxOlderPrs = 500,
}) => {
  const workRepos = (work?.repos ?? [])
    .filter((entry) => entry?.host === "github.com")
    .map((entry) => entry.repo);
  const repos = [...new Set([...(repositories ?? []).map((repo) => repo.trim()), ...workRepos])]
    .filter(Boolean)
    .slice(0, maxRepos);
  const recordedPrs = (work?.items ?? [])
    .filter((item) => item?.source === "github" && item.kind === "pr")
    .map((item) => item.identifier.match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/))
    .filter(Boolean)
    .map(([, owner, name, number]) => ({ owner, name, number: Number(number) }));
  const login = typeof user === "string" && user !== "" ? user : undefined;
  const query = pullRequestsQuery({
    user: login,
    repos,
    harnessPrs: recordedPrs.slice(0, maxHarnessPrs),
    olderPrs: recordedPrs.slice(maxHarnessPrs, maxHarnessPrs + maxOlderPrs),
    limit,
  });
  if (query === undefined) {
    return [];
  }
  const response = await fetchImpl(graphqlUrl(apiUrl), {
    method: "POST",
    headers: { ...githubHeaders(token), "content-type": "application/json" },
    body: JSON.stringify({ query }),
  });
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} for pull requests`);
  }
  const body = await response.json();
  const data = body?.data;
  if (!data) {
    throw new Error(body?.errors?.[0]?.message ?? "GitHub returned no pull requests");
  }
  const found = Object.entries(data).flatMap(([alias, value]) =>
    alias.startsWith("harness")
      ? [{ pr: value?.pullRequest, reviewed: false }]
      : (value?.nodes ?? []).map((pr) => ({ pr, reviewed: alias === "review" }))
  );
  const older = Object.entries(data)
    .filter(([alias]) => alias.startsWith("older"))
    .flatMap(([, value]) => Object.values(value ?? {}));
  const byId = new Map();
  for (const { pr, reviewed } of found) {
    if (pr?.repository?.nameWithOwner && typeof pr.number === "number") {
      const item = normalizeGithubPullRequest(pr);
      // A search result from `review-requested:<login>` requests their review,
      // including when the request is for a team they belong to.
      if (reviewed && login !== undefined && !item.reviewRequestedFrom.includes(login)) {
        item.reviewRequestedFrom = [...item.reviewRequestedFrom, login];
      }
      const known = byId.get(item.id);
      if (known) {
        item.reviewRequestedFrom = [
          ...new Set([...known.reviewRequestedFrom, ...item.reviewRequestedFrom]),
        ];
      }
      byId.set(item.id, item);
    }
  }
  for (const pr of older) {
    if (pr?.repository?.nameWithOwner && typeof pr.number === "number") {
      const item = normalizeGithubPullRequest(pr);
      // A search result has the checks and reviews too.
      if (!byId.has(item.id)) {
        byId.set(item.id, item);
      }
    }
  }
  return [...byId.values()];
};

export {
  checksOf,
  fetchGithubPullRequests,
  graphqlUrl,
  normalizeGithubPullRequest,
  reviewOf,
  waitsOnManualStep,
};
