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
  const withFetch = async (responses, run) => {
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url) => {
      calls.push(url);
      const response = responses[Math.min(calls.length - 1, responses.length - 1)];
      return {
        ok: response.status === 200,
        status: response.status,
        json: async () => response.body,
      };
    };
    try {
      return await run(calls);
    } finally {
      globalThis.fetch = original;
    }
  };

  test("waits for a version the registry has not served yet", async () => {
    const published = { dependencies: { "@chealt/a": "1.2.3" } };
    await withFetch([{ status: 404 }, { status: 200, body: published }], async (calls) => {
      const result = await fetchPublished("@chealt/a", "1.2.3", { attempts: 2, delay: 0 });
      expect(result).toEqual(published);
      expect(calls).toHaveLength(2);
    });
  });

  test("fails after the last 404 attempt", async () => {
    await withFetch([{ status: 404 }], async (calls) => {
      await expect(fetchPublished("@chealt/a", "1.2.3", { attempts: 2, delay: 0 })).rejects.toThrow(
        "registry responded 404"
      );
      expect(calls).toHaveLength(2);
    });
  });

  test("does not retry other registry errors", async () => {
    await withFetch([{ status: 500 }], async (calls) => {
      await expect(fetchPublished("@chealt/a", "1.2.3", { attempts: 2, delay: 0 })).rejects.toThrow(
        "registry responded 500"
      );
      expect(calls).toHaveLength(1);
    });
  });
});
