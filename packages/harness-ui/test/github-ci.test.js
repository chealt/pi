import { describe, expect, test } from "bun:test";
import { failingBranch, fetchGithubDefaultBranchCi } from "../src/lib/github-ci.js";
import { loadCi } from "../src/lib/issues.js";

const suite = (workflow, conclusion, at, { status = "COMPLETED" } = {}) => ({
  status,
  conclusion,
  workflowRun: {
    url: `https://github.com/chealt/pi/actions/runs/${workflow}-${at}`,
    createdAt: at,
    updatedAt: at,
    workflow: { name: workflow },
  },
});

/** A repository node; `commits` newest first, each a list of suites. */
const repository = (nameWithOwner, commits) => ({
  nameWithOwner,
  defaultBranchRef: {
    name: "main",
    target: { history: { nodes: commits.map((nodes) => ({ checkSuites: { nodes } })) } },
  },
});

const mockGithub = (data, { status = 200 } = {}) => {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify(status === 200 ? { data } : { message: "nope" }), {
      status,
    });
  };
  return { fetch, requests };
};

describe("failingBranch", () => {
  test("fails when any workflow's latest completed run failed, since its first failure in a row", () => {
    const item = failingBranch(
      repository("chealt/pi", [
        // Still running: the latest completed run decides.
        [suite("CI", null, "2026-01-04T00:00:00Z", { status: "IN_PROGRESS" })],
        [
          suite("CI", "FAILURE", "2026-01-03T00:00:00Z"),
          suite("Docs", "SUCCESS", "2026-01-03T00:00:00Z"),
        ],
        [suite("CI", "TIMED_OUT", "2026-01-02T00:00:00Z")],
        [suite("CI", "SUCCESS", "2026-01-01T00:00:00Z")],
      ])
    );
    expect(item).toEqual({
      id: "github:ci:chealt/pi",
      repo: "chealt/pi",
      branch: "main",
      url: "https://github.com/chealt/pi/actions/runs/CI-2026-01-03T00:00:00Z",
      detail: "CI",
      updatedAt: "2026-01-03T00:00:00Z",
      since: "2026-01-02T00:00:00Z",
    });
  });

  test("passes when every workflow's latest completed run passed", () => {
    expect(
      failingBranch(
        repository("chealt/pi", [
          [suite("CI", "SUCCESS", "2026-01-03T00:00:00Z")],
          [suite("CI", "FAILURE", "2026-01-02T00:00:00Z")],
        ])
      )
    ).toBeUndefined();
    expect(failingBranch(null)).toBeUndefined();
  });
});

describe("fetchGithubDefaultBranchCi", () => {
  test("reads every repo in one GraphQL request", async () => {
    const { fetch, requests } = mockGithub({
      repo0: repository("chealt/pi", [[suite("CI", "FAILURE", "2026-01-03T00:00:00Z")]]),
      repo1: repository("chealt/other", [[suite("CI", "SUCCESS", "2026-01-03T00:00:00Z")]]),
    });
    const items = await fetchGithubDefaultBranchCi({
      token: "t",
      repositories: ["chealt/pi"],
      work: {
        repos: [
          { host: "github.com", repo: "chealt/other" },
          { host: "gitlab.com", repo: "x/y" },
        ],
      },
      apiUrl: "https://api.github.com",
      fetch,
    });
    expect(items.map((item) => item.id)).toEqual(["github:ci:chealt/pi"]);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://api.github.com/graphql");
    expect(requests[0].init.headers.authorization).toBe("Bearer t");
    expect(requests[0].init.headers["user-agent"]).toBe("chealt-harness-ui");
    expect(requests[0].body.query).toContain('repo1: repository(owner: "chealt", name: "other")');
    expect(requests[0].body.query).not.toContain('"x"');
  });

  test("asks nothing without repos and reports GitHub's errors", async () => {
    const { fetch, requests } = mockGithub({});
    expect(await fetchGithubDefaultBranchCi({ repositories: [], fetch })).toEqual([]);
    expect(requests).toHaveLength(0);
    const failing = mockGithub({}, { status: 401 });
    await expect(
      fetchGithubDefaultBranchCi({ repositories: ["chealt/pi"], fetch: failing.fetch })
    ).rejects.toThrow("GitHub answered 401 for default-branch CI");
  });
});

describe("loadCi", () => {
  test("keeps each source's error while the others load", async () => {
    const results = await loadCi(
      [
        { id: "github", ci: async () => [{ id: "a" }] },
        { id: "bad", ci: async () => Promise.reject(new Error("down")) },
        { id: "linear" },
      ],
      { work: {} }
    );
    expect(results.map((result) => [result.source.id, result.ci.length, result.error])).toEqual([
      ["github", 1, undefined],
      ["bad", 0, "down"],
    ]);
  });
});
