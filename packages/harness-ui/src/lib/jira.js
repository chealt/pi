/**
 * Read-only Jira issues through Jira's REST API. Server only: the API token
 * never reaches the browser.
 */
const JIRA_API_PATH = "/rest/api/3/search/jql";

/** The JQL query for the optional JQL snippet and project filter. */
const buildJql = ({ jql, project } = {}) => {
  const clauses = [];
  const trimmedJql = jql?.trim();
  const trimmedProject = project?.trim();
  if (trimmedJql) {
    clauses.push(trimmedProject ? `(${trimmedJql})` : trimmedJql);
  }
  if (trimmedProject) {
    const escaped = trimmedProject.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    clauses.push(`project = "${escaped}"`);
  }
  return clauses.join(" AND ");
};

const stateType = (status) => {
  const category = String(status?.statusCategory?.key ?? "").toLowerCase();
  if (category === "new") {
    return "unstarted";
  }
  if (category === "indeterminate") {
    return "started";
  }
  if (category === "done") {
    return "done";
  }
  return category || "unstarted";
};

/** A Jira REST issue in the shared issue view model. */
const normalizeJiraIssue = (issue, baseUrl) => {
  const fields = issue.fields ?? {};
  const base = String(baseUrl ?? "").replace(/\/$/, "");
  return {
    id: `jira:${issue.id}`,
    source: "jira",
    sourceLabel: "Jira",
    identifier: issue.key,
    title: fields.summary,
    url: `${base}/browse/${issue.key}`,
    state: fields.status?.name ?? "Unknown",
    stateType: stateType(fields.status),
    // In progress, with a status named like "In Review".
    inReview: stateType(fields.status) === "started" && /review/i.test(fields.status?.name ?? ""),
    assignee: fields.assignee?.displayName ?? undefined,
    // Account ids, for matching the signed-in user (fetchJiraUser).
    assignees: fields.assignee?.accountId ? [fields.assignee.accountId] : [],
    author: fields.reporter?.accountId ?? undefined,
    labels: (fields.labels ?? []).filter(Boolean),
    detail: fields.project?.name ?? undefined,
    updatedAt: fields.updated,
  };
};

const jiraHeaders = (email, apiToken) => ({
  accept: "application/json",
  authorization: `Basic ${btoa(`${email}:${apiToken}`)}`,
});

/** The account id of the user the API token belongs to (`GET /myself`). */
const fetchJiraUser = async ({ baseUrl, email, apiToken, fetch: fetchImpl = fetch }) => {
  if (!baseUrl || !email || !apiToken) {
    throw new Error("Jira base URL, email and API token are not configured");
  }
  const response = await fetchImpl(`${String(baseUrl).replace(/\/$/, "")}/rest/api/3/myself`, {
    headers: jiraHeaders(email, apiToken),
  });
  if (!response.ok) {
    throw new Error(`Jira answered ${response.status} for the user`);
  }
  const { accountId } = await response.json();
  if (typeof accountId !== "string" || accountId === "") {
    throw new Error("Jira returned no account id");
  }
  return accountId;
};

const JIRA_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

/**
 * The JQL for the home page dashboard: open issues (status category not
 * Done) in the configured JQL and project, assigned to the API token's user,
 * or one of `keys` (the issues the harness created or commented on). With no
 * JQL or project configured, only the user's and the harness's issues.
 */
const buildDashboardJql = ({ jql, project, keys = [] } = {}) => {
  const scope = buildJql({ jql, project });
  const open = "statusCategory != Done";
  const worked = keys.filter((key) => JIRA_KEY.test(key));
  const any = [
    ...(scope ? [`(${scope})`] : []),
    "assignee = currentUser()",
    ...(worked.length > 0 ? [`key in (${worked.join(", ")})`] : []),
  ];
  return `${open} AND (${any.join(" OR ")})`;
};

/**
 * Fetch issues from Jira as normalized issue view models. Rejects on an
 * HTTP error so the page can show that source's error state.
 */
const fetchJiraIssues = async ({
  baseUrl,
  email,
  apiToken,
  jql,
  project,
  query: rawQuery,
  fetch: fetchImpl = fetch,
  limit = 100,
}) => {
  if (!baseUrl || !email || !apiToken) {
    throw new Error("Jira base URL, email and API token are not configured");
  }
  const url = new URL(`${String(baseUrl).replace(/\/$/, "")}${JIRA_API_PATH}`);
  const query = rawQuery ?? buildJql({ jql, project });
  if (query) {
    url.searchParams.set("jql", query);
  }
  url.searchParams.set("maxResults", String(limit));
  url.searchParams.set("fields", "summary,status,assignee,reporter,labels,updated,project");
  const response = await fetchImpl(url, { headers: jiraHeaders(email, apiToken) });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Jira answered ${response.status}${body ? `: ${body.slice(0, 200)}` : ""}`);
  }
  const data = await response.json();
  if (!Array.isArray(data.issues)) {
    throw new Error("Jira returned no issues list");
  }
  return data.issues.map((issue) => normalizeJiraIssue(issue, baseUrl));
};

/** The home page dashboard's Jira issues: see `buildDashboardJql`. */
const fetchJiraDashboardIssues = ({ work, jql, project, ...options }) =>
  fetchJiraIssues({
    ...options,
    query: buildDashboardJql({
      jql,
      project,
      keys: (work?.items ?? [])
        .filter((item) => item?.source === "jira" && item.kind === "issue")
        .map((item) => item.identifier),
    }),
  });

export {
  buildDashboardJql,
  fetchJiraDashboardIssues,
  buildJql,
  fetchJiraIssues,
  fetchJiraUser,
  JIRA_API_PATH,
  normalizeJiraIssue,
};
