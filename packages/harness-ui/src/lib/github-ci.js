/**
 * The dashboard's default-branch CI, through one GraphQL request per page
 * load. Server only: the token never reaches the browser.
 *
 * For each repo the user works in, the latest completed run of each
 * workflow on the default branch, read from the check suites of its most
 * recent commits. The branch is failing when the latest completed run of
 * any workflow failed.
 */
import { GITHUB_API_URL } from "./github.js";
import { graphqlUrl } from "./github-prs.js";

const FAILED = new Set(["FAILURE", "TIMED_OUT", "STARTUP_FAILURE"]);

const quote = (value) => JSON.stringify(String(value));

/** The one GraphQL query: a `repoN` alias per repo. */
const ciQuery = (repos, commits) =>
  `query DefaultBranchCi {\n${repos
    .map(({ owner, name }, index) => {
      const history = `history(first: ${commits}) { nodes { checkSuites(first: 30) { nodes { status conclusion workflowRun { url createdAt updatedAt workflow { name } } } } } }`;
      return `repo${index}: repository(owner: ${quote(owner)}, name: ${quote(name)}) { nameWithOwner defaultBranchRef { name target { ... on Commit { ${history} } } } }`;
    })
    .join("\n")}\n}`;

/**
 * A repository node as a failing default-branch item (`{ id, repo, branch,
 * url, detail, updatedAt, since }`), or `undefined` when every workflow's
 * latest completed run passed. `url` is the most recent failing run, `since`
 * when its workflow started failing (its oldest failed run in a row).
 */
const failingBranch = (repository) => {
  const repo = repository?.nameWithOwner;
  const branch = repository?.defaultBranchRef?.name;
  const commits = repository?.defaultBranchRef?.target?.history?.nodes ?? [];
  if (!repo || !branch) {
    return undefined;
  }
  // Completed runs per workflow, newest first (commits come newest first).
  const runs = new Map();
  for (const commit of commits) {
    for (const suite of commit?.checkSuites?.nodes ?? []) {
      const run = suite?.workflowRun;
      const workflow = run?.workflow?.name;
      if (suite?.status === "COMPLETED" && workflow) {
        runs.set(workflow, [
          ...(runs.get(workflow) ?? []),
          { ...run, conclusion: suite.conclusion },
        ]);
      }
    }
  }
  const failing = [...runs.entries()]
    .filter(([, list]) => FAILED.has(list[0].conclusion))
    .map(([workflow, list]) => {
      const passed = list.findIndex((run) => !FAILED.has(run.conclusion));
      const streak = passed === -1 ? list : list.slice(0, passed);
      return {
        workflow,
        latest: list[0],
        since: streak.at(-1).updatedAt ?? streak.at(-1).createdAt,
      };
    });
  if (failing.length === 0) {
    return undefined;
  }
  const latest = failing.toSorted((a, b) =>
    String(b.latest.updatedAt).localeCompare(String(a.latest.updatedAt))
  )[0];
  return {
    id: `github:ci:${repo}`,
    repo,
    branch,
    url: latest.latest.url,
    detail: failing.map((entry) => entry.workflow).join(", "),
    updatedAt: latest.latest.updatedAt,
    since: failing.map((entry) => entry.since).toSorted()[0],
  };
};

/**
 * The failing default branches of `repositories` and `work.repos` on
 * github.com (harness-work.js), up to `maxRepos`, reading each one's last
 * `commits` commits.
 */
const fetchGithubDefaultBranchCi = async ({
  token,
  repositories,
  work,
  apiUrl = GITHUB_API_URL,
  fetch: fetchImpl = fetch,
  maxRepos = 10,
  commits = 10,
}) => {
  const workRepos = (work?.repos ?? [])
    .filter((entry) => entry?.host === "github.com")
    .map((entry) => entry.repo);
  const repos = [...new Set([...(repositories ?? []).map((repo) => repo.trim()), ...workRepos])]
    .map((repo) => repo.match(/^([\w.-]+)\/([\w.-]+)$/))
    .filter(Boolean)
    .slice(0, maxRepos)
    .map(([, owner, name]) => ({ owner, name }));
  if (repos.length === 0) {
    return [];
  }
  const response = await fetchImpl(graphqlUrl(apiUrl), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ query: ciQuery(repos, commits) }),
  });
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} for default-branch CI`);
  }
  const body = await response.json();
  if (!body?.data) {
    throw new Error(body?.errors?.[0]?.message ?? "GitHub returned no default-branch CI");
  }
  return Object.values(body.data).map(failingBranch).filter(Boolean);
};

export { failingBranch, fetchGithubDefaultBranchCi };
