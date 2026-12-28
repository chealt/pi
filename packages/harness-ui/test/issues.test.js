import { describe, expect, test } from "bun:test";
import {
  fetchGithubDashboardIssues,
  fetchGithubIssues,
  fetchGithubUser,
  linkedIssues,
  normalizeGithubIssue,
} from "../src/lib/github.js";
import { dashboardIssues, loadIssueSources, loadUser, sortIssues } from "../src/lib/issues.js";

describe("GitHub issues", () => {
  test("normalizes issues and ignores pull requests", async () => {
    let url;
    let headers;
    const fetch = async (request, init) => {
      url = request;
      headers = init.headers;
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
    // GitHub answers 403 without a User-Agent, and Workers do not add one.
    expect(headers["user-agent"]).toBe("chealt-harness-ui");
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
      assignees: ["ada"],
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
        { id: "a", assignee: "Ada", assignees: ["u-ada"] },
        { id: "b", assignee: "Grace" },
      ])
    ).toEqual([
      { id: "a", assignee: "Ada", kind: "issue", assignees: ["u-ada"] },
      // A display name isn't an id: without ids it's nobody's to match.
      { id: "b", assignee: "Grace", kind: "issue", assignees: [] },
    ]);
  });
});

describe("who the user is", () => {
  test("GitHub: the token's login, with all assignees and the author on issues", async () => {
    let url;
    const fetch = async (request) => {
      url = String(request);
      return Response.json({ login: "ada" });
    };
    await expect(
      fetchGithubUser({ token: "t", apiUrl: "https://github.example/", fetch })
    ).resolves.toBe("ada");
    expect(url).toBe("https://github.example/user");
    await expect(
      fetchGithubUser({ token: "t", fetch: async () => new Response("", { status: 401 }) })
    ).rejects.toThrow("GitHub answered 401 for the user");
    expect(
      normalizeGithubIssue(
        {
          number: 1,
          state: "open",
          user: { login: "grace" },
          assignee: { login: "ada" },
          assignees: [{ login: "ada" }, { login: "linus" }],
        },
        "o/r"
      )
    ).toMatchObject({ assignee: "ada", assignees: ["ada", "linus"], author: "grace" });
  });

  test("asks each source once and keeps the ones that fail apart", async () => {
    let asked = 0;
    const { user, errors } = await loadUser([
      {
        id: "github",
        label: "GitHub",
        user: async () => {
          asked += 1;
          return "ada";
        },
      },
      { id: "linear", label: "Linear", user: async () => Promise.reject(new Error("Bad key")) },
      { id: "other", label: "Other" },
    ]);
    expect(asked).toBe(1);
    expect(user).toEqual({ github: "ada" });
    expect(errors).toEqual([
      { source: expect.objectContaining({ id: "linear" }), error: "Bad key" },
    ]);
  });
});

describe("GitHub dashboard issues", () => {
  const issue = (number, extra = {}) => ({
    number,
    title: `Issue ${number}`,
    html_url: `https://github.com/chealt/pi/issues/${number}`,
    state: "open",
    labels: [],
    updated_at: "2026-01-01T00:00:00Z",
    ...extra,
  });

  test("loads the configured and worked-in repos, assigned issues and review links", async () => {
    const urls = [];
    const fetch = async (request) => {
      const url = new URL(request);
      urls.push(`${url.pathname}${url.search}`);
      if (url.pathname === "/repos/chealt/pi/issues") {
        return Response.json([issue(1), issue(2)]);
      }
      if (url.pathname === "/repos/chealt/site/issues") {
        return Response.json([]);
      }
      if (url.pathname === "/issues") {
        return Response.json([
          issue(9, {
            repository_url: "https://api.github.com/repos/other/repo",
            assignee: { login: "ada" },
          }),
          issue(10, {
            repository_url: "https://api.github.com/repos/other/repo",
            pull_request: {},
          }),
        ]);
      }
      if (url.pathname === "/search/issues") {
        return Response.json({
          items: [
            {
              repository_url: "https://api.github.com/repos/chealt/pi",
              body: "Closes #2 and fixes other/repo#9",
            },
          ],
        });
      }
      return new Response("not found", { status: 404 });
    };
    const issues = await fetchGithubDashboardIssues({
      token: "t",
      repositories: ["chealt/pi"],
      work: {
        repos: [
          { host: "github.com", repo: "chealt/pi" },
          { host: "github.com", repo: "chealt/site" },
          { host: "bitbucket.org", repo: "team/repo" },
        ],
      },
      user: "ada",
      apiUrl: "https://github.example",
      fetch,
    });
    expect(urls).toEqual([
      "/repos/chealt/pi/issues?state=open&per_page=100",
      "/repos/chealt/site/issues?state=open&per_page=100",
      "/issues?filter=assigned&state=open&per_page=100",
      "/search/issues?q=is%3Apr+is%3Aopen+review-requested%3Aada&per_page=100",
    ]);
    expect(issues.map((entry) => [entry.identifier, entry.reviewRequestedFrom])).toEqual([
      ["chealt/pi#1", undefined],
      ["chealt/pi#2", ["ada"]],
      ["other/repo#9", ["ada"]],
    ]);
  });

  test("skips the review search without the user, and rejects a failed request", async () => {
    const seen = [];
    const issues = await fetchGithubDashboardIssues({
      token: "t",
      repositories: [],
      apiUrl: "https://github.example",
      fetch: async (request) => {
        seen.push(new URL(request).pathname);
        return Response.json([]);
      },
    });
    expect(issues).toEqual([]);
    expect(seen).toEqual(["/issues"]);
    await expect(
      fetchGithubDashboardIssues({
        token: "t",
        repositories: [],
        apiUrl: "https://github.example",
        fetch: async () => new Response("no", { status: 403 }),
      })
    ).rejects.toThrow("GitHub answered 403 for your assigned issues");
  });

  test("loads a review-requested PR's closed issue when it isn't a candidate", async () => {
    const seen = [];
    const issues = await fetchGithubDashboardIssues({
      token: "t",
      repositories: [],
      user: "ada",
      apiUrl: "https://github.example",
      fetch: async (request) => {
        const url = new URL(request);
        seen.push(url.pathname);
        if (url.pathname === "/issues") {
          return Response.json([]);
        }
        if (url.pathname === "/search/issues") {
          return Response.json({
            items: [
              {
                repository_url: "https://api.github.com/repos/other/pr",
                body: "Fixes #7",
              },
            ],
          });
        }
        if (url.pathname === "/repos/other/pr/issues/7") {
          return Response.json(issue(7, { state: "open" }));
        }
        return new Response("not found", { status: 404 });
      },
    });
    expect(seen).toEqual(["/issues", "/search/issues", "/repos/other/pr/issues/7"]);
    expect(issues.map((entry) => [entry.identifier, entry.reviewRequestedFrom])).toEqual([
      ["other/pr#7", ["ada"]],
    ]);
  });

  test("reads the issues a PR body closes", () => {
    expect(linkedIssues("Closes #4, resolves: #5\nFixes a/b#6, see #7", "chealt/pi")).toEqual([
      "chealt/pi#4",
      "chealt/pi#5",
      "a/b#6",
    ]);
  });
});

describe("loadIssueSources for the dashboard", () => {
  test("loads each source's dashboard candidates with its user id and the work", async () => {
    const seen = [];
    const work = { repos: [], items: [] };
    const results = await loadIssueSources(
      [
        {
          id: "github",
          load: async () => ["load"],
          dashboard: async (context) => {
            seen.push(context);
            return ["dashboard"];
          },
        },
        { id: "other", load: async () => ["load"] },
      ],
      { dashboard: { user: { github: "ada" }, work } }
    );
    expect(results.map((result) => result.issues)).toEqual([["dashboard"], ["load"]]);
    expect(seen).toEqual([{ user: "ada", work }]);
  });
});
