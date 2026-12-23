/**
 * Read-only GitHub issues through GitHub's REST API. Server only: the token
 * never reaches the browser.
 */
const GITHUB_API_URL = "https://api.github.com";

/** A GitHub REST issue in the shared issue view model. */
const normalizeGithubIssue = (issue, repo) => ({
  id: `github:${repo}#${issue.number}`,
  source: "github",
  sourceLabel: "GitHub",
  identifier: `${repo}#${issue.number}`,
  title: issue.title,
  url: issue.html_url,
  state: issue.state === "open" ? "Open" : "Closed",
  stateType: issue.state,
  assignee: issue.assignee?.login ?? undefined,
  // Logins, for matching the signed-in user (fetchGithubUser).
  assignees: (issue.assignees ?? (issue.assignee ? [issue.assignee] : []))
    .map((user) => user?.login)
    .filter(Boolean),
  author: issue.user?.login ?? undefined,
  labels: (issue.labels ?? [])
    .map((label) => (typeof label === "string" ? label : label.name))
    .filter(Boolean),
  detail: repo,
  updatedAt: issue.updated_at,
});

const githubHeaders = (token) => ({
  accept: "application/vnd.github+json",
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});

/** Fetch open issues from each configured repository as normalized view models. */
const fetchGithubIssues = async ({
  token,
  repositories,
  apiUrl = GITHUB_API_URL,
  fetch: fetchImpl = fetch,
  limit = 100,
}) => {
  const repos = (repositories ?? []).map((repo) => repo.trim()).filter(Boolean);
  const issues = [];
  for (const repo of repos) {
    const url = new URL(`${apiUrl.replace(/\/$/, "")}/repos/${repo}/issues`);
    url.searchParams.set("state", "open");
    url.searchParams.set("per_page", String(limit));
    const response = await fetchImpl(url, { headers: githubHeaders(token) });
    if (!response.ok) {
      throw new Error(`GitHub answered ${response.status} for ${repo}`);
    }
    const list = await response.json();
    if (!Array.isArray(list)) {
      throw new Error(`GitHub returned no issues for ${repo}`);
    }
    issues.push(
      ...list
        .filter((issue) => !issue.pull_request)
        .map((issue) => normalizeGithubIssue(issue, repo))
    );
  }
  return issues;
};

/** The login of the user the token belongs to (`GET /user`). */
const fetchGithubUser = async ({ token, apiUrl = GITHUB_API_URL, fetch: fetchImpl = fetch }) => {
  const response = await fetchImpl(`${apiUrl.replace(/\/$/, "")}/user`, {
    headers: githubHeaders(token),
  });
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} for the user`);
  }
  const { login } = await response.json();
  if (typeof login !== "string" || login === "") {
    throw new Error("GitHub returned no login");
  }
  return login;
};

export { fetchGithubIssues, fetchGithubUser, GITHUB_API_URL, normalizeGithubIssue };
