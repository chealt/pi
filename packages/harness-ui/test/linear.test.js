import { describe, expect, test } from "bun:test";
import {
  fetchLinearDashboardIssues,
  fetchLinearIssues,
  linearDashboardFilter,
  fetchLinearViewer,
  ISSUES_QUERY,
  linearFilter,
  normalizeLinearIssue,
} from "../src/lib/linear.js";

const node = {
  id: "abc",
  identifier: "ENG-42",
  title: "Fix the build",
  url: "https://linear.app/chealt/issue/ENG-42/fix-the-build",
  priorityLabel: "Urgent",
  updatedAt: "2026-01-02T03:04:00.000Z",
  state: { name: "In Progress", type: "started" },
  assignee: { id: "user-ada", name: "Ada" },
  creator: { id: "user-grace" },
  team: { key: "ENG", name: "Engineering" },
  project: { name: "Harness" },
  labels: { nodes: [{ name: "bug" }, { name: "ui" }] },
};

describe("Linear issues", () => {
  test("normalizes a GraphQL issue into the shared view model", () => {
    expect(normalizeLinearIssue(node)).toEqual({
      id: "linear:abc",
      source: "linear",
      sourceLabel: "Linear",
      identifier: "ENG-42",
      title: "Fix the build",
      url: "https://linear.app/chealt/issue/ENG-42/fix-the-build",
      state: "In Progress",
      stateType: "started",
      inReview: false,
      assignee: "Ada",
      assignees: ["user-ada"],
      author: "user-grace",
      labels: ["bug", "ui"],
      detail: "Engineering · Harness",
      updatedAt: "2026-01-02T03:04:00.000Z",
    });
  });

  test("normalizes an issue with missing optional fields", () => {
    expect(
      normalizeLinearIssue({
        id: "x",
        identifier: "X-1",
        title: "Bare",
        url: "https://linear.app/x",
        state: null,
      })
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

  test("builds an optional team/project filter", () => {
    expect(linearFilter({})).toBeUndefined();
    expect(linearFilter({ team: "ENG" })).toEqual({
      team: { or: [{ key: { eq: "ENG" } }, { id: { eq: "ENG" } }] },
    });
    expect(linearFilter({ project: "Harness" })).toEqual({
      project: { or: [{ id: { eq: "Harness" } }, { name: { eq: "Harness" } }] },
    });
    expect(linearFilter({ team: "ENG", project: "Harness" })).toEqual({
      team: { or: [{ key: { eq: "ENG" } }, { id: { eq: "ENG" } }] },
      project: { or: [{ id: { eq: "Harness" } }, { name: { eq: "Harness" } }] },
    });
  });

  test("posts the query with the API key and filters to the Linear API", async () => {
    let request;
    const fetch = async (url, init) => {
      request = { url, init, body: JSON.parse(init.body) };
      return Response.json({ data: { issues: { nodes: [node] } } });
    };
    const issues = await fetchLinearIssues({
      apiKey: "lin-secret",
      team: "ENG",
      project: "Harness",
      apiUrl: "https://linear.example/graphql",
      fetch,
    });
    expect(request.url).toBe("https://linear.example/graphql");
    expect(request.init.method).toBe("POST");
    expect(request.init.headers.authorization).toBe("lin-secret");
    expect(request.body.query).toBe(ISSUES_QUERY);
    expect(request.body.variables).toEqual({
      filter: {
        team: { or: [{ key: { eq: "ENG" } }, { id: { eq: "ENG" } }] },
        project: { or: [{ id: { eq: "Harness" } }, { name: { eq: "Harness" } }] },
      },
      first: 100,
    });
    expect(issues).toHaveLength(1);
    expect(issues[0].identifier).toBe("ENG-42");
  });

  test("rejects HTTP and GraphQL errors", async () => {
    await expect(
      fetchLinearIssues({
        apiKey: "lin-secret",
        fetch: async () => new Response("nope", { status: 401 }),
      })
    ).rejects.toThrow("Linear answered 401: nope");
    await expect(
      fetchLinearIssues({
        apiKey: "lin-secret",
        fetch: async () =>
          Response.json({ errors: [{ message: "Bad filter" }, { message: "No access" }] }),
      })
    ).rejects.toThrow("Linear API error: Bad filter; No access");
    await expect(
      fetchLinearIssues({
        apiKey: "lin-secret",
        fetch: async () => Response.json({ data: {} }),
      })
    ).rejects.toThrow("Linear API returned no issues list");
    await expect(fetchLinearIssues({ apiKey: "" })).rejects.toThrow(
      "Linear API key is not configured"
    );
  });

  test("tells who the API key's user is", async () => {
    let body;
    const fetch = async (_url, init) => {
      body = JSON.parse(init.body);
      return Response.json({ data: { viewer: { id: "user-ada" } } });
    };
    await expect(fetchLinearViewer({ apiKey: "k", fetch })).resolves.toBe("user-ada");
    expect(body.query).toContain("viewer");
    await expect(
      fetchLinearViewer({
        apiKey: "k",
        fetch: async () => Response.json({ errors: [{ message: "Bad key" }] }),
      })
    ).rejects.toThrow("Linear API error: Bad key");
    await expect(fetchLinearViewer({})).rejects.toThrow("not configured");
  });
});

describe("Linear dashboard issues", () => {
  test("marks a started state named like review as in review", () => {
    expect(normalizeLinearIssue(node).inReview).toBe(false);
    expect(
      normalizeLinearIssue({ ...node, state: { name: "In Review", type: "started" } }).inReview
    ).toBe(true);
    expect(
      normalizeLinearIssue({ ...node, state: { name: "Review later", type: "backlog" } }).inReview
    ).toBe(false);
  });

  test("filters open issues in scope, assigned to the user or worked on", () => {
    const open = { state: { type: { nin: ["completed", "canceled"] } } };
    expect(linearDashboardFilter({ identifiers: ["ENG-1"] })).toEqual({
      and: [
        open,
        {
          or: [
            { assignee: { isMe: { eq: true } } },
            { team: { key: { eq: "ENG" } }, number: { eq: 1 } },
          ],
        },
      ],
    });
    expect(linearDashboardFilter()).toEqual({
      and: [open, { assignee: { isMe: { eq: true } } }],
    });
    expect(linearDashboardFilter({ team: "ENG", identifiers: ["OPS-7", "not a key"] })).toEqual({
      and: [
        open,
        {
          or: [
            linearFilter({ team: "ENG" }),
            { assignee: { isMe: { eq: true } } },
            { team: { key: { eq: "OPS" } }, number: { eq: 7 } },
          ],
        },
      ],
    });
  });

  test("asks for the worked-on Linear issues", async () => {
    let body;
    const issues = await fetchLinearDashboardIssues({
      apiKey: "k",
      team: "ENG",
      work: {
        items: [
          { source: "linear", kind: "issue", identifier: "OPS-7" },
          { source: "jira", kind: "issue", identifier: "JIRA-1" },
        ],
      },
      apiUrl: "https://linear.example",
      fetch: async (_url, init) => {
        body = JSON.parse(init.body);
        return Response.json({ data: { issues: { nodes: [node] } } });
      },
    });
    expect(body.variables.filter.and[1].or).toContainEqual({
      team: { key: { eq: "OPS" } },
      number: { eq: 7 },
    });
    expect(body.variables.filter.and[1].or).toHaveLength(3);
    expect(issues[0].identifier).toBe("ENG-42");
  });
});
