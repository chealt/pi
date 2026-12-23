import { describe, expect, test } from "bun:test";
import { buildJql, fetchJiraIssues, JIRA_API_PATH, normalizeJiraIssue } from "../src/lib/jira.js";

const issue = {
  id: "10001",
  key: "ENG-42",
  fields: {
    summary: "Fix the build",
    status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
    assignee: { displayName: "Ada" },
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
      assignee: "Ada",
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
    expect(url.searchParams.get("fields")).toBe("summary,status,assignee,labels,updated,project");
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
});
