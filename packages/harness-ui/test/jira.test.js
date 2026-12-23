import { describe, expect, test } from "bun:test";
import {
  buildDashboardJql,
  buildJql,
  fetchJiraDashboardIssues,
  fetchJiraIssues,
  fetchJiraUser,
  JIRA_API_PATH,
  normalizeJiraIssue,
} from "../src/lib/jira.js";

const issue = {
  id: "10001",
  key: "ENG-42",
  fields: {
    summary: "Fix the build",
    status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
    assignee: { displayName: "Ada", accountId: "acc-ada" },
    reporter: { accountId: "acc-grace" },
    labels: ["bug", "ui"],
    project: { name: "Harness" },
    updated: "2026-01-02T03:04:00.000Z",
  },
};

describe("Jira issues", () => {
  test("normalizes a Jira issue into the shared view model", () => {
    expect(normalizeJiraIssue(issue, "https://chealt.atlassian.net/")).toEqual({
      id: "jira:10001",
      source: "jira",
      sourceLabel: "Jira",
      identifier: "ENG-42",
      title: "Fix the build",
      url: "https://chealt.atlassian.net/browse/ENG-42",
      state: "In Progress",
      stateType: "started",
      inReview: false,
      assignee: "Ada",
      assignees: ["acc-ada"],
      author: "acc-grace",
      labels: ["bug", "ui"],
      detail: "Harness",
      updatedAt: "2026-01-02T03:04:00.000Z",
    });
  });

  test("normalizes an issue with missing optional fields", () => {
    expect(
      normalizeJiraIssue(
        { id: "2", key: "X-1", fields: { summary: "Bare", updated: "2026-01-01T00:00:00Z" } },
        "https://jira.example"
      )
    ).toMatchObject({
      state: "Unknown",
      stateType: "unstarted",
      assignee: undefined,
      assignees: [],
      author: undefined,
      labels: [],
      detail: undefined,
    });
  });

  test("builds JQL from JQL and project filters", () => {
    expect(buildJql()).toBe("");
    expect(buildJql({ jql: "assignee = currentUser()" })).toBe("assignee = currentUser()");
    expect(buildJql({ project: "ENG" })).toBe('project = "ENG"');
    expect(buildJql({ jql: "resolution = Unresolved", project: "ENG" })).toBe(
      '(resolution = Unresolved) AND project = "ENG"'
    );
    expect(buildJql({ jql: "project = A OR project = B", project: "ENG" })).toBe(
      '(project = A OR project = B) AND project = "ENG"'
    );
  });

  test("requests issues with Basic auth and filters from the Jira API", async () => {
    let request;
    const fetch = async (url, init) => {
      request = { url, init };
      return Response.json({ issues: [issue] });
    };
    const issues = await fetchJiraIssues({
      baseUrl: "https://jira.example/",
      email: "ada@example.com",
      apiToken: "jira-secret",
      jql: "resolution = Unresolved",
      project: "ENG",
      fetch,
    });
    const url = new URL(String(request.url));
    expect(url.origin + url.pathname).toBe(`https://jira.example${JIRA_API_PATH}`);
    expect(url.searchParams.get("jql")).toBe('(resolution = Unresolved) AND project = "ENG"');
    expect(url.searchParams.get("maxResults")).toBe("100");
    expect(url.searchParams.get("fields")).toBe(
      "summary,status,assignee,reporter,labels,updated,project"
    );
    expect(request.init.headers.authorization).toBe(`Basic ${btoa("ada@example.com:jira-secret")}`);
    expect(issues).toHaveLength(1);
    expect(issues[0].identifier).toBe("ENG-42");
  });

  test("omits an empty JQL filter", async () => {
    let request;
    const fetch = async (url, init) => {
      request = { url, init };
      return Response.json({ issues: [] });
    };
    await fetchJiraIssues({
      baseUrl: "https://jira.example",
      email: "ada@example.com",
      apiToken: "jira-secret",
      fetch,
    });
    expect(new URL(String(request.url)).searchParams.has("jql")).toBe(false);
  });

  test("rejects HTTP errors, malformed responses and missing config", async () => {
    await expect(
      fetchJiraIssues({
        baseUrl: "https://jira.example",
        email: "ada@example.com",
        apiToken: "jira-secret",
        fetch: async () => new Response("nope", { status: 401 }),
      })
    ).rejects.toThrow("Jira answered 401: nope");
    await expect(
      fetchJiraIssues({
        baseUrl: "https://jira.example",
        email: "ada@example.com",
        apiToken: "jira-secret",
        fetch: async () => Response.json({}),
      })
    ).rejects.toThrow("Jira returned no issues list");
    await expect(fetchJiraIssues({ baseUrl: "https://jira.example" })).rejects.toThrow(
      "Jira base URL, email and API token are not configured"
    );
  });

  test("tells who the API token's user is", async () => {
    let request;
    const fetch = async (url, init) => {
      request = { url: String(url), authorization: init.headers.authorization };
      return Response.json({ accountId: "acc-ada", displayName: "Ada" });
    };
    await expect(
      fetchJiraUser({ baseUrl: "https://jira.example/", email: "a@x", apiToken: "t", fetch })
    ).resolves.toBe("acc-ada");
    expect(request).toEqual({
      url: "https://jira.example/rest/api/3/myself",
      authorization: `Basic ${btoa("a@x:t")}`,
    });
    await expect(
      fetchJiraUser({
        baseUrl: "https://jira.example",
        email: "a@x",
        apiToken: "t",
        fetch: async () => new Response("no", { status: 401 }),
      })
    ).rejects.toThrow("Jira answered 401 for the user");
    await expect(fetchJiraUser({ baseUrl: "https://jira.example" })).rejects.toThrow(
      "not configured"
    );
  });
});

describe("Jira dashboard issues", () => {
  test("marks an in-progress status named like review as in review", () => {
    expect(normalizeJiraIssue(issue, "https://jira.example").inReview).toBe(false);
    const review = {
      ...issue,
      fields: {
        ...issue.fields,
        status: { name: "Code Review", statusCategory: { key: "indeterminate" } },
      },
    };
    expect(normalizeJiraIssue(review, "https://jira.example").inReview).toBe(true);
  });

  test("builds JQL for open issues in scope, assigned to the user or worked on", () => {
    expect(buildDashboardJql({ keys: ["ENG-1"] })).toBe(
      "statusCategory != Done AND (assignee = currentUser() OR key in (ENG-1))"
    );
    expect(buildDashboardJql()).toBe("statusCategory != Done AND (assignee = currentUser())");
    expect(buildDashboardJql({ project: "OPS", keys: ["ENG-1", "nope"] })).toBe(
      'statusCategory != Done AND ((project = "OPS") OR assignee = currentUser() OR key in (ENG-1))'
    );
    expect(buildDashboardJql({ jql: "labels = x" })).toBe(
      "statusCategory != Done AND ((labels = x) OR assignee = currentUser())"
    );
  });

  test("requests the dashboard JQL with the worked-on keys", async () => {
    let url;
    await fetchJiraDashboardIssues({
      baseUrl: "https://jira.example",
      email: "a@example.com",
      apiToken: "t",
      project: "OPS",
      work: { items: [{ source: "jira", kind: "issue", identifier: "ENG-9" }] },
      fetch: async (request) => {
        url = new URL(String(request));
        return Response.json({ issues: [] });
      },
    });
    expect(url.searchParams.get("jql")).toBe(
      'statusCategory != Done AND ((project = "OPS") OR assignee = currentUser() OR key in (ENG-9))'
    );
  });
});
