import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  changedWorkspaceDeps,
  dependencyChanges,
  publishedManifest,
} from "../release-dependency-updates.mjs";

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

// A repository with two workspace packages, and a tag on the release that
// pinned the first package's version at the time.
const makeRepository = () => {
  const root = mkdtempSync(join(tmpdir(), "dependency-updates-"));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=test", ...args], {
      cwd: root,
      encoding: "utf8",
    });
  const write = (dir, manifest) => {
    mkdirSync(join(root, "packages", dir), { recursive: true });
    writeFileSync(
      join(root, "packages", dir, "package.json"),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
  };

  git("init", "-q", "-b", "main");
  write("a", { name: "@chealt/a", version: "1.0.0" });
  write("b", { name: "@chealt/b", version: "1.0.0", dependencies: { "@chealt/a": "workspace:*" } });
  write("c", { name: "@chealt/c", version: "1.0.0", dependencies: { "@chealt/a": "workspace:^" } });
  git("add", "-A");
  git("commit", "-qm", "feat: base");
  git("tag", "b-v1.0.0");

  write("a", { name: "@chealt/a", version: "1.1.0" });
  git("add", "-A");
  git("commit", "-qm", "feat: a 1.1.0");
  return { root, git };
};

const logger = { log: () => {} };

describe("publishedManifest", () => {
  test("rewrites the manifest at the release tag with the versions at that tag", () => {
    const { root } = makeRepository();
    expect(publishedManifest(join(root, "packages/b"), "b-v1.0.0", root)).toEqual({
      name: "@chealt/b",
      version: "1.0.0",
      dependencies: { "@chealt/a": "1.0.0" },
    });
  });

  test("is undefined when the tag has no manifest for the package", () => {
    const { root } = makeRepository();
    expect(publishedManifest(join(root, "packages/unknown"), "b-v1.0.0", root)).toBeUndefined();
  });
});

describe("dependencyChanges", () => {
  test("compares with the dependency versions at the last release tag", async () => {
    const { root } = makeRepository();
    const context = {
      cwd: join(root, "packages/b"),
      lastRelease: { version: "1.0.0", gitTag: "b-v1.0.0" },
      logger,
    };
    // The registry would answer 404 for a just-published version; the tag is
    // enough to know what the release pinned.
    expect(await dependencyChanges(context, root)).toEqual([
      { name: "@chealt/a", from: "1.0.0", to: "1.1.0" },
    ]);
  });

  test("compares caret ranges too", async () => {
    const { root } = makeRepository();
    const context = {
      cwd: join(root, "packages/c"),
      lastRelease: { version: "1.0.0", gitTag: "b-v1.0.0" },
      logger,
    };
    expect(await dependencyChanges(context, root)).toEqual([
      { name: "@chealt/a", from: "^1.0.0", to: "^1.1.0" },
    ]);
  });

  test("is empty when the last release has no manifest at its tag", async () => {
    const { root } = makeRepository();
    const context = {
      cwd: join(root, "packages/b"),
      lastRelease: { version: "2.0.0", gitTag: "b-v2.0.0" },
      logger,
    };
    expect(await dependencyChanges(context, root)).toEqual([]);
  });

  test("is empty without a last release", async () => {
    expect(await dependencyChanges({ cwd: process.cwd(), lastRelease: {}, logger })).toEqual([]);
  });
});
