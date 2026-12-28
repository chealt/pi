import { describe, expect, test } from "bun:test";
import {
  checksOf,
  fetchGithubPullRequests,
  graphqlUrl,
  normalizeGithubPullRequest,
  waitsOnManualStep,
} from "../src/lib/github-prs.js";
import { loadPullRequests } from "../src/lib/issues.js";

const pr = ({ number, repo = "chealt/pi", author = "ada", rollup, suites = [], ...rest }) => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/${repo}/pull/${number}`,
  state: "OPEN",
  updatedAt: "2026-01-02T00:00:00Z",
  isDraft: false,
  author: { login: author },
  repository: { nameWithOwner: repo },
  reviewRequests: { nodes: [] },
  commits: {
    nodes: [
      {
        commit: {
          oid: `sha${number}`,
          committedDate: "2026-01-01T12:00:00Z",
          statusCheckRollup: rollup ? { state: rollup } : null,
          checkSuites: { nodes: suites },
        },
      },
    ],
  },
  ...rest,
});

const mockGithub = (data) => {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url: String(url), init, query: JSON.parse(init.body).query });
    return Response.json({ data });
  };
  return { fetch, requests };
};

describe("GitHub pull requests", () => {
  test("reduces checks to failing, pending, passing or none", () => {
    expect(checksOf({ state: "FAILURE" })).toBe("failing");
    expect(checksOf({ state: "ERROR" })).toBe("failing");
    expect(checksOf({ state: "PENDING" })).toBe("pending");
    expect(checksOf({ state: "EXPECTED" })).toBe("pending");
    expect(checksOf({ state: "SUCCESS" })).toBe("passing");
    expect(checksOf(null)).toBe("none");
  });

  test("detects waiting runs, approvals and deployment reviews", () => {
    expect(waitsOnManualStep([{ status: "COMPLETED", conclusion: "SUCCESS" }])).toBe(false);
    expect(waitsOnManualStep([{ status: "WAITING" }])).toBe(true);
    expect(waitsOnManualStep([{ status: "COMPLETED", conclusion: "ACTION_REQUIRED" }])).toBe(true);
    expect(
      waitsOnManualStep([
        { status: "IN_PROGRESS", workflowRun: { pendingDeploymentRequests: { totalCount: 1 } } },
      ])
    ).toBe(true);
    expect(waitsOnManualStep(undefined)).toBe(false);
  });

  test("normalizes a pull request into the view model's PR shape", () => {
    const item = normalizeGithubPullRequest(
      pr({
        number: 12,
        rollup: "FAILURE",
        reviewDecision: "CHANGES_REQUESTED",
        reviewRequests: {
          nodes: [{ requestedReviewer: { login: "bob" } }, { requestedReviewer: {} }],
        },
      })
    );
    expect(item).toMatchObject({
      id: "github:pr:chealt/pi#12",
      kind: "pr",
      source: "github",
      identifier: "chealt/pi#12",
      url: "https://github.com/chealt/pi/pull/12",
      stateType: "open",
      author: "ada",
      reviewRequestedFrom: ["bob"],
      review: "changes_requested",
      checks: "failing",
      waitingOnManualStep: false,
      headSha: "sha12",
      checksSince: "2026-01-01T12:00:00Z",
    });
  });

  test("finds the user's, review-requested, repo and harness PRs in one request", async () => {
    const { fetch, requests } = mockGithub({
      mine: { nodes: [pr({ number: 1, rollup: "SUCCESS" })] },
      review: { nodes: [pr({ number: 2, author: "bob" }), {}] },
      repos: { nodes: [pr({ number: 1, rollup: "SUCCESS" }), pr({ number: 3, author: "eve" })] },
      harness0: {
        pullRequest: pr({
          number: 4,
          repo: "chealt/other",
          state: "MERGED",
          suites: [{ status: "WAITING" }],
        }),
      },
    });
    const prs = await fetchGithubPullRequests({
      token: "gh-secret",
      repositories: ["chealt/pi"],
      work: {
        repos: [
          { host: "github.com", repo: "chealt/other" },
          { host: "bitbucket.org", repo: "team/repo" },
        ],
        items: [
          { source: "github", kind: "pr", identifier: "chealt/other#4" },
          { source: "github", kind: "issue", identifier: "chealt/pi#9" },
        ],
      },
      user: "ada",
      apiUrl: "https://github.example",
      fetch,
    });
    expect(requests).toHaveLength(1);
    const [{ url, init, query }] = requests;
    expect(url).toBe("https://github.example/graphql");
    expect(init.headers.authorization).toBe("Bearer gh-secret");
    expect(init.headers["user-agent"]).toBe("chealt-harness-ui");
    expect(query).toContain('"is:pr is:open author:ada"');
    expect(query).toContain('"is:pr is:open review-requested:ada"');
    expect(query).toContain('"is:pr is:open repo:chealt/pi repo:chealt/other"');
    expect(query).toContain('repository(owner: "chealt", name: "other") { pullRequest(number: 4)');
    expect(query).not.toContain("team/repo");
    expect(prs.map((item) => item.identifier)).toEqual([
      "chealt/pi#1",
      "chealt/pi#2",
      "chealt/pi#3",
      "chealt/other#4",
    ]);
    expect(prs[1].reviewRequestedFrom).toEqual(["ada"]);
    expect(prs[3]).toMatchObject({
      stateType: "merged",
      waitingOnManualStep: true,
      checks: "none",
      review: "none",
    });
    expect(query).toContain("reviewDecision");
  });

  test("asks for the state of the harness PRs past the first ones", async () => {
    const { fetch, requests } = mockGithub({
      repos: { nodes: [pr({ number: 3, rollup: "FAILURE" })] },
      harness0: { pullRequest: pr({ number: 4 }) },
      older0: {
        pr3: pr({ number: 3 }),
        pr2: pr({ number: 2, state: "MERGED" }),
        pr1: null,
      },
      older1: null,
    });
    const prs = await fetchGithubPullRequests({
      token: "t",
      repositories: ["chealt/pi"],
      work: {
        repos: [],
        items: ["chealt/pi#4", "chealt/pi#3", "chealt/pi#2", "chealt/pi#1", "gone/repo#7"].map(
          (identifier) => ({ source: "github", kind: "pr", identifier })
        ),
      },
      maxHarnessPrs: 1,
      fetch,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].query).toContain(
      'older0: repository(owner: "chealt", name: "pi") { pr3: pullRequest(number: 3) { ...prState } pr2:'
    );
    expect(prs.map((item) => [item.identifier, item.stateType, item.checks])).toEqual([
      // The search's result, with its checks, wins over the state alone.
      ["chealt/pi#3", "open", "failing"],
      ["chealt/pi#4", "open", "none"],
      ["chealt/pi#2", "merged", "none"],
    ]);
  });

  test("asks nothing without a user, repos or harness PRs", async () => {
    const { fetch, requests } = mockGithub({});
    expect(await fetchGithubPullRequests({ token: "t", fetch })).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  test("reports GitHub's errors", async () => {
    const failing = async () => new Response("no", { status: 502 });
    await expect(
      fetchGithubPullRequests({ token: "t", user: "ada", fetch: failing })
    ).rejects.toThrow("GitHub answered 502 for pull requests");
    const invalid = async () => Response.json({ errors: [{ message: "Bad query" }] });
    await expect(
      fetchGithubPullRequests({ token: "t", user: "ada", fetch: invalid })
    ).rejects.toThrow("Bad query");
  });

  test("uses GitHub Enterprise's GraphQL endpoint", () => {
    expect(graphqlUrl("https://api.github.com")).toBe("https://api.github.com/graphql");
    expect(graphqlUrl("https://ghe.example/api/v3/")).toBe("https://ghe.example/api/graphql");
  });

  test("loads each PR source independently", async () => {
    const results = await loadPullRequests(
      [
        { id: "github", pullRequests: async ({ user }) => [{ id: user }] },
        { id: "other", pullRequests: async () => Promise.reject(new Error("down")) },
        { id: "linear" },
      ],
      { user: { github: "ada" } }
    );
    expect(results.map(({ source, prs, error }) => [source.id, prs, error])).toEqual([
      ["github", [{ id: "ada" }], undefined],
      ["other", [], "down"],
    ]);
  });
});
