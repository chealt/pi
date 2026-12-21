import { describe, expect, test } from "bun:test";
import { changedWorkspaceDeps, fetchPublished } from "../release-dependency-updates.mjs";

const versions = { "@chealt/a": "1.2.3", "@chealt/b": "0.4.0" };

describe("changedWorkspaceDeps", () => {
  test("is empty when the published ranges match the current versions", () => {
    const pkg = {
      dependencies: { "@chealt/a": "workspace:*", other: "^2.0.0" },
    };
    const published = {
      dependencies: { "@chealt/a": "1.2.3", other: "^1.0.0" },
    };
    expect(changedWorkspaceDeps(pkg, published, versions)).toEqual([]);
  });

  test("lists workspace dependencies released since the last publish", () => {
    const pkg = {
      dependencies: { "@chealt/a": "workspace:*" },
      peerDependencies: { "@chealt/b": "workspace:^" },
    };
    const published = {
      dependencies: { "@chealt/a": "1.2.2" },
      peerDependencies: { "@chealt/b": "^0.4.0" },
    };
    expect(changedWorkspaceDeps(pkg, published, versions)).toEqual([
      { name: "@chealt/a", from: "1.2.2", to: "1.2.3" },
    ]);
  });

  test("lists workspace dependencies added since the last publish", () => {
    const pkg = { dependencies: { "@chealt/b": "workspace:^" } };
    expect(changedWorkspaceDeps(pkg, {}, versions)).toEqual([
      { name: "@chealt/b", from: undefined, to: "^0.4.0" },
    ]);
  });

  test("ignores devDependencies", () => {
    const pkg = { devDependencies: { "@chealt/a": "workspace:*" } };
    const published = { devDependencies: { "@chealt/a": "0.0.1" } };
    expect(changedWorkspaceDeps(pkg, published, versions)).toEqual([]);
  });
});

describe("fetchPublished", () => {
  test("retries a version npm accepted but has not served yet", async () => {
    let requests = 0;
    const manifest = { name: "@chealt/a", version: "1.2.3" };
    const published = await fetchPublished("@chealt/a", "1.2.3", {
      attempts: 3,
      retryDelayMs: 0,
      request: async () => {
        requests += 1;
        return requests < 3
          ? { ok: false, status: 404 }
          : { ok: true, status: 200, json: async () => manifest };
      },
    });
    expect(published).toEqual(manifest);
    expect(requests).toBe(3);
  });

  test("fails on a response other than a missing version", async () => {
    const request = async () => ({ ok: false, status: 500 });
    await expect(
      fetchPublished("@chealt/a", "1.2.3", { request, retryDelayMs: 0 })
    ).rejects.toThrow(/registry responded 500/);
  });

  test("gives up when the version never appears", async () => {
    let requests = 0;
    const request = async () => {
      requests += 1;
      return { ok: false, status: 404 };
    };
    await expect(
      fetchPublished("@chealt/a", "1.2.3", { request, attempts: 2, retryDelayMs: 0 })
    ).rejects.toThrow(/registry responded 404/);
    expect(requests).toBe(2);
  });
});
