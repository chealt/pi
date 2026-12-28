/**
 * The GitHub issues that sessions recorded and that are still open, through
 * one GraphQL request. Server only. A session rarely records that its issue
 * was closed (a merged PR does that), and the lists of open issues hold only
 * some repositories, so neither tells whether a recorded issue is open.
 */
import { GITHUB_API_URL, githubHeaders, normalizeGithubIssue } from "./github.js";
import { graphqlUrl } from "./github-prs.js";

const ISSUE_FIELDS = `
  number title url state updatedAt
  repository { nameWithOwner }
  author { login }
  assignees(first: 10) { nodes { login } }
  labels(first: 20) { nodes { name } }`;

/** A GraphQL issue as the REST API has it, for `normalizeGithubIssue`. */
const restIssue = (issue) => ({
  number: issue.number,
  title: issue.title,
  html_url: issue.url,
  state: String(issue.state).toLowerCase(),
  updated_at: issue.updatedAt,
  user: issue.author,
  assignee: issue.assignees?.nodes?.[0],
  assignees: issue.assignees?.nodes ?? [],
  labels: issue.labels?.nodes ?? [],
});

/**
 * The open ones of `work`'s (harness-work.js) GitHub issues, up to `maxIssues`
 * (the most recent first), normalized. Numbers that are no issue, or that the
 * token can't read, are left out.
 */
const fetchGithubWorkIssues = async ({
  token,
  work,
  apiUrl = GITHUB_API_URL,
  fetch: fetchImpl = fetch,
  maxIssues = 500,
}) => {
  const repos = new Map();
  const recorded = (work?.items ?? [])
    .filter((item) => item?.source === "github" && item.kind === "issue")
    .map((item) => item.identifier.match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/))
    .filter(Boolean)
    .slice(0, maxIssues);
  for (const [, owner, name, number] of recorded) {
    const repo = `owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}`;
    repos.set(repo, [...(repos.get(repo) ?? []), Number(number)]);
  }
  if (repos.size === 0) {
    return [];
  }
  const lookups = [...repos].map(
    ([repo, numbers], index) =>
      `issues${index}: repository(${repo}) { ${numbers
        .map((number) => `issue${number}: issue(number: ${number}) { ...issue }`)
        .join(" ")} }`
  );
  const query = `query WorkIssues {\n${lookups.join("\n")}\n}\nfragment issue on Issue {${ISSUE_FIELDS}}`;
  const response = await fetchImpl(graphqlUrl(apiUrl), {
    method: "POST",
    headers: { ...githubHeaders(token), "content-type": "application/json" },
    body: JSON.stringify({ query }),
  });
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} for the sessions' issues`);
  }
  // A number that is no issue is null, with an error next to the data.
  const body = await response.json();
  if (!body?.data) {
    throw new Error(body?.errors?.[0]?.message ?? "GitHub returned no issues");
  }
  return Object.entries(body.data)
    .filter(([alias]) => alias.startsWith("issues"))
    .flatMap(([, repo]) => Object.values(repo ?? {}))
    .filter((issue) => issue?.state === "OPEN")
    .map((issue) => normalizeGithubIssue(restIssue(issue), issue.repository.nameWithOwner));
};

export { fetchGithubWorkIssues };
