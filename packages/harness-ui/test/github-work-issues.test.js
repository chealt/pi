import { describe, expect, test } from "bun:test";
import { fetchGithubWorkIssues } from "../src/lib/github-work-issues.js";

const recorded = (identifier, kind = "issue") => ({ source: "github", kind, identifier });

describe("fetchGithubWorkIssues", () => {
  test("returns only the recorded issues that are open", async () => {
    let query;
    const node = (number, state) => ({
      number,
      title: `Issue ${number}`,
      url: `https://github.com/chealt/pi/issues/${number}`,
      state,
      updatedAt: "2026-01-01T00:00:00Z",
      repository: { nameWithOwner: "chealt/pi" },
      author: { login: "ada" },
      assignees: { nodes: [{ login: "grace" }] },
      labels: { nodes: [{ name: "bug" }] },
    });
    const issues = await fetchGithubWorkIssues({
      token: "t",
      work: {
        items: [
          recorded("chealt/pi#1"),
          recorded("chealt/pi#2"),
          recorded("chealt/pi#3"),
          recorded("chealt/gone#4"),
          recorded("chealt/pi#5", "pr"),
        ],
      },
      fetch: async (_url, init) => {
        ({ query } = JSON.parse(init.body));
        return Response.json({
          data: {
            issues0: { issue1: node(1, "OPEN"), issue2: node(2, "CLOSED"), issue3: null },
            issues1: null,
          },
          errors: [{ message: "Could not resolve to an Issue with the number of 3." }],
        });
      },
    });
    expect(query).toContain("issue2: issue(number: 2)");
    expect(query).not.toContain("number: 5");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      id: "github:chealt/pi#1",
      identifier: "chealt/pi#1",
      state: "Open",
      assignees: ["grace"],
      labels: ["bug"],
    });
  });

  test("asks nothing without recorded issues, and rejects a failed request", async () => {
    const fetch = async () => new Response("no", { status: 502 });
    expect(await fetchGithubWorkIssues({ token: "t", work: undefined, fetch })).toEqual([]);
    await expect(
      fetchGithubWorkIssues({ token: "t", work: { items: [recorded("chealt/pi#1")] }, fetch })
    ).rejects.toThrow("GitHub answered 502 for the sessions' issues");
  });
});
