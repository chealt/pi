import { describe, expect, test } from "bun:test";
import { changedWorkspaceDeps, fetchPublished } from "../release-dependency-updates.mjs";

const response = (status, body = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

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
  test("retries a version the registry has not served yet", async () => {
    const statuses = [404, 404, 200];
    const delays = [];
    let calls = 0;
    const published = await fetchPublished("@chealt/a", "1.2.3", {
      attempts: 3,
      delayMs: 25,
      fetchImpl: async () => response(statuses[calls++], { name: "@chealt/a" }),
      sleepImpl: async (ms) => delays.push(ms),
    });

    expect(calls).toBe(3);
    expect(delays).toEqual([25, 25]);
    expect(published).toEqual({ name: "@chealt/a" });
  });

  test("fails when the version never appears", async () => {
    let calls = 0;
    let delays = 0;
    const error = await fetchPublished("@chealt/a", "1.2.3", {
      attempts: 2,
      fetchImpl: async () => {
        calls++;
        return response(404);
      },
      sleepImpl: async () => {
        delays++;
      },
    }).catch((caught) => caught);

    expect(error.message).toBe("@chealt/a@1.2.3: registry responded 404");
    expect(calls).toBe(2);
    expect(delays).toBe(1);
  });

  test("does not retry errors other than a missing version", async () => {
    let calls = 0;
    const error = await fetchPublished("@chealt/a", "1.2.3", {
      attempts: 3,
      fetchImpl: async () => {
        calls++;
        return response(500);
      },
      sleepImpl: async () => {
        throw new Error("should not sleep");
      },
    }).catch((caught) => caught);

    expect(error.message).toBe("@chealt/a@1.2.3: registry responded 500");
    expect(calls).toBe(1);
  });
});
