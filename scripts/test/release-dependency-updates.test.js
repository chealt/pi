import { describe, expect, test } from "bun:test";
import { changedWorkspaceDeps } from "../release-dependency-updates.mjs";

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
