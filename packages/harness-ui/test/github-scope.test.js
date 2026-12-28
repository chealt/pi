import { describe, expect, test } from "bun:test";
import { fetchGithubAppRepositories } from "../src/lib/github.js";
import { githubScope } from "../src/lib/github-scope.js";

const work = {
  repos: [
    { host: "github.com", repo: "Chealt/Site" },
    { host: "github.com", repo: "other/private" },
    { host: "bitbucket.org", repo: "chealt/pi" },
  ],
  items: [],
};

describe("githubScope", () => {
  test("a token's listed repositories and the work pass through", async () => {
    const scope = githubScope({ repositories: ["chealt/pi"], listRepositories: undefined });
    expect(await scope(work)).toEqual({ repositories: ["chealt/pi"], work });
  });

  test("the app's repositories: worked in first, unconnected ones left out, listed once", async () => {
    let lists = 0;
    const scope = githubScope({
      app: true,
      repositories: [],
      listRepositories: async () => {
        lists += 1;
        return ["chealt/pi", "chealt/site"];
      },
    });
    expect(await scope(work)).toEqual({
      repositories: ["chealt/site", "chealt/pi"],
      work: { repos: [{ host: "github.com", repo: "chealt/site" }], items: [] },
    });
    expect(await scope()).toEqual({ repositories: ["chealt/pi", "chealt/site"], work: undefined });
    expect(lists).toBe(1);
  });

  test("a lapsed connection rejects with why", async () => {
    const scope = githubScope({ app: true, error: "Connect GitHub again", repositories: [] });
    await expect(scope()).rejects.toThrow("Connect GitHub again");
  });
});

describe("fetchGithubAppRepositories", () => {
  test("reads every page of every installation, the most recently pushed first", async () => {
    const pages = {
      "/user/installations?per_page=2&page=1": {
        installations: [{ id: 1 }, { id: 2, suspended_at: "2026-01-01T00:00:00Z" }],
      },
      "/user/installations?per_page=2&page=2": { installations: [] },
      "/user/installations/1/repositories?per_page=2&page=1": {
        repositories: [
          { full_name: "chealt/old", pushed_at: "2025-01-01T00:00:00Z" },
          { full_name: "chealt/archived", pushed_at: "2026-01-02T00:00:00Z", archived: true },
        ],
      },
      "/user/installations/1/repositories?per_page=2&page=2": {
        repositories: [{ full_name: "chealt/pi", pushed_at: "2026-01-01T00:00:00Z" }],
      },
    };
    const repositories = await fetchGithubAppRepositories({
      token: "t",
      apiUrl: "https://github.example",
      perPage: 2,
      fetch: async (url) => Response.json(pages[url.slice("https://github.example".length)]),
    });
    expect(repositories).toEqual(["chealt/pi", "chealt/old"]);
  });

  test("asks to connect again once access was revoked on GitHub", async () => {
    await expect(
      fetchGithubAppRepositories({
        token: "t",
        fetch: async () => new Response("", { status: 401 }),
      })
    ).rejects.toThrow("connect it again in Settings");
  });
});
