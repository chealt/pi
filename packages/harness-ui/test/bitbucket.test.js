import { describe, expect, test } from "bun:test";
import {
  checksOf,
  failingBitbucketBranch,
  fetchBitbucketDefaultBranchCi,
  fetchBitbucketPullRequests,
  fetchBitbucketUser,
  normalizeBitbucketPullRequest,
} from "../src/lib/bitbucket.js";
import { loadIssueSources } from "../src/lib/issues.js";

const ADA = "{ada}";
const BOB = "{bob}";
const credentials = { email: "ada@example.com", apiToken: "secret", apiUrl: "https://bb.test/2.0" };

const pr = ({ id, repo = "team/app", author = ADA, ...rest }) => ({
  id,
  title: `PR ${id}`,
  state: "OPEN",
  draft: false,
  updated_on: "2026-01-02T00:00:00Z",
  author: { uuid: author },
  links: { html: { href: `https://bitbucket.org/${repo}/pull-requests/${id}` } },
  source: { commit: { hash: `sha${id}` }, repository: { full_name: repo } },
  destination: { repository: { full_name: repo } },
  reviewers: [],
  participants: [],
  ...rest,
});

/** Bitbucket answering `routes` by path; a number is an error status, a missing path a 404. */
const mockBitbucket = (routes) => {
  const requests = [];
  const fetch = async (url, init) => {
    const path = decodeURIComponent(url.pathname.replace("/2.0", ""));
    requests.push({ path, params: Object.fromEntries(url.searchParams), init });
    const route = routes[path];
    const answer = typeof route === "function" ? route(url.searchParams) : (route ?? 404);
    return typeof answer === "number"
      ? new Response("no", { status: answer })
      : Response.json(answer);
  };
  return { fetch, requests, paths: () => requests.map((request) => request.path) };
};

describe("Bitbucket user", () => {
  test("is the API token's, by UUID", async () => {
    const { fetch, requests } = mockBitbucket({ "/user": { uuid: ADA } });
    expect(await fetchBitbucketUser({ ...credentials, fetch })).toBe(ADA);
    expect(requests[0].init.headers.authorization).toBe(`Basic ${btoa("ada@example.com:secret")}`);
  });

  test("reports Bitbucket's errors", async () => {
    const { fetch } = mockBitbucket({ "/user": 401 });
    await expect(fetchBitbucketUser({ ...credentials, fetch })).rejects.toThrow(
      "Bitbucket answered 401 for the user"
    );
  });
});

describe("Bitbucket pull requests", () => {
  test("reduces build statuses to failing, pending, passing or none", () => {
    expect(checksOf([{ state: "SUCCESSFUL" }, { state: "FAILED" }])).toBe("failing");
    expect(checksOf([{ state: "STOPPED" }])).toBe("failing");
    expect(checksOf([{ state: "SUCCESSFUL" }, { state: "INPROGRESS" }])).toBe("pending");
    expect(checksOf([{ state: "SUCCESSFUL" }])).toBe("passing");
    expect(checksOf([])).toBe("none");
  });

  test("normalizes a pull request into the view model's PR shape", () => {
    expect(
      normalizeBitbucketPullRequest(
        pr({
          id: 12,
          draft: true,
          reviewers: [{ uuid: BOB }, { uuid: "{eve}" }],
          participants: [
            { user: { uuid: BOB }, role: "REVIEWER", state: "approved" },
            { user: { uuid: "{eve}" }, role: "REVIEWER", state: null },
          ],
        }),
        "team/app"
      )
    ).toMatchObject({
      id: "bitbucket:pr:team/app#12",
      kind: "pr",
      source: "bitbucket",
      identifier: "team/app#12",
      url: "https://bitbucket.org/team/app/pull-requests/12",
      state: "Draft",
      stateType: "open",
      author: ADA,
      // Bob already answered.
      reviewRequestedFrom: ["{eve}"],
      review: "approved",
    });
    const declined = normalizeBitbucketPullRequest(pr({ id: 1, state: "DECLINED" }), "team/app");
    expect(declined).toMatchObject({ stateType: "closed", review: "none" });
  });

  test("finds the user's, reviewed, repo and harness PRs, with the user's checks", async () => {
    const { fetch, requests, paths } = mockBitbucket({
      [`/workspaces/team/pullrequests/${ADA}`]: {
        values: [pr({ id: 1 }), pr({ id: 5, repo: "team/x" })],
      },
      "/repositories/team/app/pullrequests": (params) =>
        params.get("page") === "1"
          ? { values: [pr({ id: 1 }), pr({ id: 3, author: BOB })], next: "https://bb.test/next" }
          : { values: [pr({ id: 2, author: BOB, reviewers: [{ uuid: ADA }] })] },
      "/repositories/other/lib/pullrequests/4": pr({ id: 4, repo: "other/lib", state: "MERGED" }),
      "/repositories/team/app/commit/sha1/statuses": {
        values: [
          { state: "FAILED", updated_on: "2026-01-03T00:00:00Z" },
          { state: "FAILED", updated_on: "2026-01-02T00:00:00Z" },
        ],
      },
      "/repositories/team/app/commit/sha2/statuses": { values: [{ state: "SUCCESSFUL" }] },
      // #5's builds: 404, as in a fork the token can't read.
    });
    const prs = await fetchBitbucketPullRequests({
      ...credentials,
      repositories: ["team/app"],
      work: {
        repos: [
          { host: "github.com", repo: "chealt/pi" },
          { host: "bitbucket.org", repo: "other/lib" },
        ],
        items: [
          { source: "bitbucket", kind: "pr", identifier: "other/lib#4" },
          { source: "github", kind: "pr", identifier: "chealt/pi#9" },
        ],
      },
      user: ADA,
      fetch,
    });
    expect(
      Object.fromEntries(prs.map((item) => [item.identifier, [item.stateType, item.checks]]))
    ).toEqual({
      "team/app#1": ["open", "failing"],
      "team/x#5": ["open", "none"],
      "team/app#3": ["open", "none"],
      "team/app#2": ["open", "passing"],
      "other/lib#4": ["merged", "none"],
    });
    expect(prs.find((item) => item.identifier === "team/app#1").checksSince).toBe(
      "2026-01-02T00:00:00Z"
    );
    // Nobody's to act on, so its builds aren't asked for.
    expect(paths()).not.toContain("/repositories/team/app/commit/sha3/statuses");
    expect(paths().join(" ")).not.toContain("chealt/pi");
    expect(
      requests.find((request) => request.path === "/repositories/team/app/pullrequests").params
    ).toMatchObject({ state: "OPEN", fields: "+values.reviewers,+values.participants" });
  });

  test("skips an unreadable repository from the sessions, but reports a configured one", async () => {
    const { fetch } = mockBitbucket({});
    const work = { repos: [{ host: "bitbucket.org", repo: "gone/repo" }] };
    expect(await fetchBitbucketPullRequests({ ...credentials, work, user: ADA, fetch })).toEqual(
      []
    );
    await expect(
      fetchBitbucketPullRequests({ ...credentials, repositories: ["team/typo"], fetch })
    ).rejects.toThrow("Bitbucket answered 404 for pull requests in team/typo");
  });

  test("asks nothing without repositories", async () => {
    const { fetch, requests } = mockBitbucket({});
    expect(await fetchBitbucketPullRequests({ ...credentials, user: ADA, fetch })).toEqual([]);
    expect(requests).toHaveLength(0);
  });
});

const pipeline = (build, result, at, target = {}) => ({
  build_number: build,
  state: result ? { name: "COMPLETED", result: { name: result } } : { name: "IN_PROGRESS" },
  created_on: at,
  completed_on: result ? at : undefined,
  target: {
    type: "pipeline_ref_target",
    ref_name: "main",
    selector: { type: "branches", pattern: "main" },
    ...target,
  },
});

describe("Bitbucket default-branch CI", () => {
  test("fails when a pipeline's latest completed run failed, since its first failure in a row", () => {
    expect(
      failingBitbucketBranch({
        repo: "team/app",
        branch: "main",
        pipelines: [
          pipeline(9, undefined, "2026-01-09T00:00:00Z"),
          pipeline(8, "SUCCESSFUL", "2026-01-08T00:00:00Z", {
            selector: { type: "custom", pattern: "nightly" },
          }),
          pipeline(7, "FAILED", "2026-01-07T00:00:00Z"),
          pipeline(6, "ERROR", "2026-01-06T00:00:00Z"),
          pipeline(5, "SUCCESSFUL", "2026-01-05T00:00:00Z"),
          pipeline(4, "FAILED", "2026-01-04T00:00:00Z"),
        ],
      })
    ).toEqual({
      id: "bitbucket:ci:team/app",
      repo: "team/app",
      branch: "main",
      url: "https://bitbucket.org/team/app/pipelines/results/7",
      detail: "branches: main",
      updatedAt: "2026-01-07T00:00:00Z",
      since: "2026-01-06T00:00:00Z",
    });
  });

  test("passes with a passing or stopped latest run, or only a pull request's failure", () => {
    const branch = (pipelines) =>
      failingBitbucketBranch({ repo: "team/app", branch: "main", pipelines });
    expect(branch([])).toBeUndefined();
    expect(
      branch([
        pipeline(2, "SUCCESSFUL", "2026-01-02T00:00:00Z"),
        pipeline(1, "FAILED", "2026-01-01T00:00:00Z"),
      ])
    ).toBeUndefined();
    expect(branch([pipeline(1, "STOPPED", "2026-01-01T00:00:00Z")])).toBeUndefined();
    expect(
      branch([
        pipeline(1, "FAILED", "2026-01-01T00:00:00Z", { type: "pipeline_pullrequest_target" }),
      ])
    ).toBeUndefined();
  });

  test("reads the pipelines of each repository's main branch", async () => {
    const { fetch, requests } = mockBitbucket({
      "/repositories/team/app": { mainbranch: { name: "main" } },
      "/repositories/team/app/pipelines": {
        values: [pipeline(3, "FAILED", "2026-01-03T00:00:00Z")],
      },
      // Pipelines aren't enabled here: a 404.
      "/repositories/team/docs": { mainbranch: { name: "main" } },
      // Without a commit there's no main branch.
      "/repositories/team/empty": { mainbranch: null },
    });
    const items = await fetchBitbucketDefaultBranchCi({
      ...credentials,
      repositories: ["team/app", "team/docs", "team/empty"],
      work: { repos: [{ host: "bitbucket.org", repo: "gone/repo" }] },
      fetch,
    });
    expect(items.map((item) => item.id)).toEqual(["bitbucket:ci:team/app"]);
    expect(
      requests.find((request) => request.path === "/repositories/team/app/pipelines").params
    ).toMatchObject({ "target.branch": "main", sort: "-created_on" });
  });

  test("reports a token that can't read pipelines", async () => {
    const { fetch } = mockBitbucket({
      "/repositories/team/app": { mainbranch: { name: "main" } },
      "/repositories/team/app/pipelines": 403,
    });
    await expect(
      fetchBitbucketDefaultBranchCi({ ...credentials, repositories: ["team/app"], fetch })
    ).rejects.toThrow("Bitbucket answered 403 for pipelines of team/app");
  });
});

test("a source without issues isn't asked for them", async () => {
  const results = await loadIssueSources([
    { id: "bitbucket" },
    { id: "github", load: async () => [{ id: "a" }] },
  ]);
  expect(results.map((result) => result.source.id)).toEqual(["github"]);
});
