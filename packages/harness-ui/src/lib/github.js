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

/**
 * The headers of every GitHub request. GitHub answers 403 without a
 * `User-Agent`, and Cloudflare Workers do not add one.
 */
const githubHeaders = (token) => ({
  accept: "application/vnd.github+json",
  "user-agent": "chealt-harness-ui",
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

/**
 * The repositories a GitHub App's user token reaches, through the app's
 * installations, as `owner/name`: archived ones left out, the most recently
 * pushed first.
 */
const fetchGithubAppRepositories = async ({
  token,
  apiUrl = GITHUB_API_URL,
  fetch: fetchImpl = fetch,
  perPage = 100,
}) => {
  const base = apiUrl.replace(/\/$/, "");
  const all = async (path, field) => {
    const found = [];
    for (let page = 1; ; page += 1) {
      const response = await fetchImpl(`${base}${path}?per_page=${perPage}&page=${page}`, {
        headers: githubHeaders(token),
      });
      // Revoked on GitHub: harness-cloud only finds out at the next refresh.
      if (response.status === 401) {
        throw new Error(
          "GitHub no longer accepts the connection; disconnect and connect it again in Settings"
        );
      }
      if (!response.ok) {
        throw new Error(`GitHub answered ${response.status} for your connected repositories`);
      }
      const items = (await response.json())[field] ?? [];
      found.push(...items);
      if (items.length < perPage) {
        return found;
      }
    }
  };
  const installations = await all("/user/installations", "installations");
  const repositories = await Promise.all(
    installations
      .filter((installation) => !installation.suspended_at)
      .map(({ id }) => all(`/user/installations/${id}/repositories`, "repositories"))
  );
  return repositories
    .flat()
    .filter((repository) => !repository.archived)
    .toSorted((a, b) => String(b.pushed_at ?? "").localeCompare(String(a.pushed_at ?? "")))
    .map((repository) => repository.full_name);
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

// "Closes #12", "fixes owner/repo#12", ...: the issues a PR body links.
const LINKED_ISSUE =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:([\w.-]+\/[\w.-]+))?#(\d+)\b/gi;

/** The `owner/repo#n` issues a PR's body closes, `repo` being the PR's own. */
const linkedIssues = (body, repo) =>
  [...String(body ?? "").matchAll(LINKED_ISSUE)].map(
    ([, other, number]) => `${other ?? repo}#${number}`
  );

/** The `owner/repo` an issue or search result belongs to. */
const issueRepo = (issue) => {
  const fullName = issue.repository?.full_name;
  if (typeof fullName === "string") {
    return fullName;
  }
  const match = String(issue.repository_url ?? "").match(/\/repos\/([^/]+)\/([^/?#]+)/);
  return match ? `${match[1]}/${match[2]}` : undefined;
};

const githubJson = async (url, { token, fetchImpl, what }) => {
  const response = await fetchImpl(url, { headers: githubHeaders(token) });
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} for ${what}`);
  }
  return response.json();
};

/**
 * The home page dashboard's GitHub issues: the open issues of the configured
 * `repositories` and of the repos the user works in (`work.repos` on
 * github.com, from harness-work.js), the most recent first, up to `maxRepos`
 * repos; plus the open issues assigned to the token's user in any repo
 * (`GET /issues?filter=assigned`). An issue that an open PR requesting
 * the user's review closes ("Closes #n" in its body, `GET /search/issues`
 * with `review-requested:<login>`) gets the user in `reviewRequestedFrom`;
 * if it wasn't among those candidates it is fetched from its repo.
 */
const fetchGithubDashboardIssues = async ({
  token,
  repositories,
  work,
  user,
  apiUrl = GITHUB_API_URL,
  fetch: fetchImpl = fetch,
  limit = 100,
  maxRepos = 10,
}) => {
  const base = apiUrl.replace(/\/$/, "");
  const workRepos = (work?.repos ?? [])
    .filter((entry) => entry?.host === "github.com")
    .map((entry) => entry.repo);
  const repos = [...new Set([...(repositories ?? []).map((repo) => repo.trim()), ...workRepos])]
    .filter(Boolean)
    .slice(0, maxRepos);
  const byId = new Map();
  for (const issue of await fetchGithubIssues({
    token,
    repositories: repos,
    apiUrl,
    fetch: fetchImpl,
    limit,
  })) {
    byId.set(issue.id, issue);
  }
  const assignedUrl = new URL(`${base}/issues`);
  assignedUrl.searchParams.set("filter", "assigned");
  assignedUrl.searchParams.set("state", "open");
  assignedUrl.searchParams.set("per_page", String(limit));
  const assigned = await githubJson(assignedUrl, {
    token,
    fetchImpl,
    what: "your assigned issues",
  });
  for (const issue of Array.isArray(assigned) ? assigned : []) {
    const repo = issueRepo(issue);
    if (!issue.pull_request && typeof repo === "string") {
      const normalized = normalizeGithubIssue(issue, repo);
      byId.set(normalized.id, normalized);
    }
  }
  if (typeof user === "string" && user !== "") {
    const searchUrl = new URL(`${base}/search/issues`);
    searchUrl.searchParams.set("q", `is:pr is:open review-requested:${user}`);
    searchUrl.searchParams.set("per_page", String(limit));
    const search = await githubJson(searchUrl, {
      token,
      fetchImpl,
      what: "PRs requesting your review",
    });
    const linkedIssue = async (identifier) => {
      const known = byId.get(`github:${identifier}`);
      if (known) {
        return known;
      }
      const [repo, number] = identifier.split("#");
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") || !/^\d+$/.test(number ?? "")) {
        return undefined;
      }
      const url = new URL(`${base}/repos/${repo}/issues/${number}`);
      const response = await fetchImpl(url, { headers: githubHeaders(token) });
      if (!response.ok) {
        return undefined;
      }
      const raw = await response.json();
      if (!raw || raw.pull_request) {
        return undefined;
      }
      const fetched = normalizeGithubIssue(raw, repo);
      byId.set(fetched.id, fetched);
      return fetched;
    };
    for (const pr of search?.items ?? []) {
      const repo = issueRepo(pr);
      for (const identifier of linkedIssues(pr.body, repo)) {
        const issue = await linkedIssue(identifier);
        if (issue) {
          issue.reviewRequestedFrom = [...new Set([...(issue.reviewRequestedFrom ?? []), user])];
        }
      }
    }
  }
  return [...byId.values()];
};

export {
  fetchGithubAppRepositories,
  fetchGithubDashboardIssues,
  fetchGithubIssues,
  fetchGithubUser,
  GITHUB_API_URL,
  githubHeaders,
  linkedIssues,
  normalizeGithubIssue,
};
