import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedWorkspaceDeps, publishedManifest } from "../release-dependency-updates.mjs";

const versions = { "@chealt/a": "1.2.3", "@chealt/b": "0.4.0" };

// A repository where @chealt/a is released after @chealt/b, so b's tagged
// release still pins a's previous version.
const makeRepository = () => {
  const root = mkdtempSync(join(tmpdir(), "dependency-updates-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" }).toString().trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  const write = (dir, pkg) => {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  };
  const commit = (message) => {
    git("add", ".");
    git("commit", "-qm", message);
  };

  write("packages/a", { name: "@chealt/a", version: "1.2.2" });
  write("packages/b", {
    name: "@chealt/b",
    version: "0.1.0",
    dependencies: { "@chealt/a": "workspace:^" },
  });
  commit("feat: base");
  git("tag", "b-v0.1.0");

  write("packages/a", { name: "@chealt/a", version: "1.2.3" });
  commit("chore(release): @chealt/a@1.2.3 [skip ci]");

  return root;
};

describe("publishedManifest", () => {
  test("pins the workspace ranges as the tagged release did", () => {
    const root = makeRepository();
    expect(publishedManifest(root, join(root, "packages/b"), "b-v0.1.0")).toEqual({
      name: "@chealt/b",
      version: "0.1.0",
      dependencies: { "@chealt/a": "^1.2.2" },
    });
  });

  test("reads the last release without asking the npm registry", () => {
    const root = makeRepository();
    const pkg = JSON.parse(readFileSync(join(root, "packages/b/package.json"), "utf8"));
    const published = publishedManifest(root, join(root, "packages/b"), "b-v0.1.0");
    expect(changedWorkspaceDeps(pkg, published, { "@chealt/a": "1.2.3" })).toEqual([
      { name: "@chealt/a", from: "^1.2.2", to: "^1.2.3" },
    ]);
  });
});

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
