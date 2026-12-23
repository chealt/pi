import { describe, expect, test } from "bun:test";
import { fetchGithubIssues, normalizeGithubIssue } from "../src/lib/github.js";
import { dashboardIssues, loadIssueSources, sortIssues } from "../src/lib/issues.js";

describe("GitHub issues", () => {
  test("normalizes issues and ignores pull requests", async () => {
    let url;
    const fetch = async (request) => {
      url = request;
      return Response.json([
        {
          number: 7,
          title: "Fix the bug",
          html_url: "https://github.com/chealt/pi/issues/7",
          state: "open",
          assignee: { login: "ada" },
          labels: [{ name: "bug" }],
          updated_at: "2026-01-02T00:00:00Z",
        },
        {
          number: 8,
          title: "A PR",
          html_url: "https://github.com/chealt/pi/pull/8",
          state: "open",
          pull_request: {},
        },
      ]);
    };
    const issues = await fetchGithubIssues({
      token: "gh-secret",
      repositories: ["chealt/pi"],
      apiUrl: "https://github.example",
      fetch,
    });
    expect(String(url)).toBe(
      "https://github.example/repos/chealt/pi/issues?state=open&per_page=100"
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toEqual(
      normalizeGithubIssue(
        {
          number: 7,
          title: "Fix the bug",
          html_url: "https://github.com/chealt/pi/issues/7",
          state: "open",
          assignee: { login: "ada" },
          labels: [{ name: "bug" }],
          updated_at: "2026-01-02T00:00:00Z",
        },
        "chealt/pi"
      )
    );
    expect(issues[0]).toMatchObject({
      source: "github",
      identifier: "chealt/pi#7",
      state: "Open",
      detail: "chealt/pi",
    });
  });

  test("rejects a failed repository request", async () => {
    await expect(
      fetchGithubIssues({
        token: "gh-secret",
        repositories: ["chealt/pi"],
        apiUrl: "https://github.example",
        fetch: async () => new Response("nope", { status: 403 }),
      })
    ).rejects.toThrow("GitHub answered 403 for chealt/pi");
  });
});

describe("issue sources", () => {
  test("sorts issues by update time and keeps source failures separate", async () => {
    expect(
      sortIssues([
        { id: "a", identifier: "A-1", updatedAt: "2026-01-01T00:00:00Z" },
        { id: "b", identifier: "B-2", updatedAt: "2026-02-01T00:00:00Z" },
      ]).map((issue) => issue.id)
    ).toEqual(["b", "a"]);

    const results = await loadIssueSources([
      { id: "broken", label: "Broken", load: async () => Promise.reject(new Error("Down")) },
      { id: "ok", label: "Ok", load: async () => [{ id: "one" }] },
    ]);
    expect(results).toEqual([
      {
        source: { id: "broken", label: "Broken", load: expect.any(Function) },
        issues: [],
        error: "Down",
      },
      {
        source: { id: "ok", label: "Ok", load: expect.any(Function) },
        issues: [{ id: "one" }],
        error: undefined,
      },
    ]);
  });
});

describe("dashboardIssues", () => {
  test("turns issues into dashboard work items", () => {
    expect(
      dashboardIssues([
        { id: "a", assignee: "ada" },
        { id: "b", assignee: undefined },
      ])
    ).toEqual([
      { id: "a", assignee: "ada", kind: "issue", assignees: ["ada"] },
      { id: "b", assignee: undefined, kind: "issue", assignees: [] },
    ]);
  });
});
