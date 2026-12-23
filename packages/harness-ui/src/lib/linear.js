/**
 * Read-only Linear issues through Linear's GraphQL API. Server only: the
 * API key never reaches the browser.
 */
const LINEAR_API_URL = "https://api.linear.app/graphql";

const ISSUES_QUERY = `query Issues($filter: IssueFilter, $first: Int!) {
  issues(filter: $filter, first: $first, orderBy: updatedAt) {
    nodes {
      id
      identifier
      title
      url
      priorityLabel
      updatedAt
      state { name type }
      assignee { id name }
      creator { id }
      team { key name }
      project { name }
      labels { nodes { name } }
    }
  }
}`;

const REVIEW = /review/i;

/** The Linear `IssueFilter` for the optional team and project filters. */
const linearFilter = ({ team, project } = {}) => {
  const filter = {};
  if (team) {
    filter.team = { or: [{ key: { eq: team } }, { id: { eq: team } }] };
  }
  if (project) {
    filter.project = { or: [{ id: { eq: project } }, { name: { eq: project } }] };
  }
  return Object.keys(filter).length > 0 ? filter : undefined;
};

/** A Linear GraphQL issue in the shared issue view model. */
const normalizeLinearIssue = (issue) => ({
  id: `linear:${issue.id}`,
  source: "linear",
  sourceLabel: "Linear",
  identifier: issue.identifier,
  title: issue.title,
  url: issue.url,
  state: issue.state?.name ?? "Unknown",
  stateType: String(issue.state?.type ?? "unstarted").toLowerCase(),
  // A started state named like "In Review".
  inReview:
    String(issue.state?.type ?? "").toLowerCase() === "started" &&
    REVIEW.test(issue.state?.name ?? ""),
  assignee: issue.assignee?.name ?? undefined,
  // User ids, for matching the signed-in user (fetchLinearViewer).
  assignees: issue.assignee?.id ? [issue.assignee.id] : [],
  author: issue.creator?.id ?? undefined,
  labels: (issue.labels?.nodes ?? []).map((label) => label.name).filter(Boolean),
  detail: [issue.team?.name, issue.project?.name].filter(Boolean).join(" · ") || undefined,
  updatedAt: issue.updatedAt,
});

const VIEWER_QUERY = "query Viewer { viewer { id } }";

/** POST a GraphQL `query` to Linear, rejecting on an HTTP or GraphQL error. */
const linearRequest = async ({ apiKey, apiUrl, fetchImpl, query, variables }) => {
  if (!apiKey) {
    throw new Error("Linear API key is not configured");
  }
  const response = await fetchImpl(apiUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: apiKey,
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Linear answered ${response.status}${body ? `: ${body.slice(0, 200)}` : ""}`);
  }
  const data = await response.json();
  if (data.errors?.length) {
    throw new Error(`Linear API error: ${data.errors.map((error) => error.message).join("; ")}`);
  }
  return data.data;
};

/** The id of the user the API key belongs to (Linear's `viewer`). */
const fetchLinearViewer = async ({ apiKey, apiUrl = LINEAR_API_URL, fetch: fetchImpl = fetch }) => {
  const data = await linearRequest({ apiKey, apiUrl, fetchImpl, query: VIEWER_QUERY });
  const id = data?.viewer?.id;
  if (typeof id !== "string" || id === "") {
    throw new Error("Linear returned no viewer");
  }
  return id;
};

/**
 * Fetch issues from Linear as normalized issue view models. Rejects on an
 * HTTP or GraphQL error so the page can show that source's error state.
 */
const fetchLinearIssues = async ({
  apiKey,
  team,
  project,
  apiUrl = LINEAR_API_URL,
  fetch: fetchImpl = fetch,
  limit = 100,
}) => {
  const data = await linearRequest({
    apiKey,
    apiUrl,
    fetchImpl,
    query: ISSUES_QUERY,
    variables: { filter: linearFilter({ team, project }), first: limit },
  });
  const nodes = data?.issues?.nodes;
  if (!Array.isArray(nodes)) {
    throw new Error("Linear API returned no issues list");
  }
  return nodes.map(normalizeLinearIssue);
};

const KEY = /^([A-Z][A-Z0-9_]*)-(\d+)$/;

/**
 * The Linear `IssueFilter` for the home page dashboard: open issues (not
 * completed or canceled) in the configured team and project, assigned to
 * the API key's user, or named by `identifiers` (`ENG-42`, the issues the
 * harness worked on).
 */
const linearDashboardFilter = ({ team, project, identifiers = [] } = {}) => {
  const open = { state: { type: { nin: ["completed", "canceled"] } } };
  const scope = linearFilter({ team, project });
  const worked = identifiers
    .map((identifier) => String(identifier).match(KEY))
    .filter(Boolean)
    .map(([, key, number]) => ({ team: { key: { eq: key } }, number: { eq: Number(number) } }));
  const any = [
    ...(scope === undefined ? [] : [scope]),
    { assignee: { isMe: { eq: true } } },
    ...worked,
  ];
  return { and: [open, any.length === 1 ? any[0] : { or: any }] };
};

/**
 * The home page dashboard's Linear issues: see `linearDashboardFilter`;
 * `work` is harness-work.js's, whose Linear items name the worked-on issues.
 */
const fetchLinearDashboardIssues = async ({
  apiKey,
  team,
  project,
  work,
  apiUrl = LINEAR_API_URL,
  fetch: fetchImpl = fetch,
  limit = 100,
}) => {
  const identifiers = (work?.items ?? [])
    .filter((item) => item?.source === "linear" && item.kind === "issue")
    .map((item) => item.identifier);
  const data = await linearRequest({
    apiKey,
    apiUrl,
    fetchImpl,
    query: ISSUES_QUERY,
    variables: { filter: linearDashboardFilter({ team, project, identifiers }), first: limit },
  });
  const nodes = data?.issues?.nodes;
  if (!Array.isArray(nodes)) {
    throw new Error("Linear API returned no issues list");
  }
  return nodes.map(normalizeLinearIssue);
};

export {
  fetchLinearDashboardIssues,
  fetchLinearIssues,
  linearDashboardFilter,
  fetchLinearViewer,
  ISSUES_QUERY,
  LINEAR_API_URL,
  linearFilter,
  normalizeLinearIssue,
  VIEWER_QUERY,
};
