import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readWorkspaceVersions,
  rewritePackageDir,
  rewriteWorkspaceDeps,
} from "../rewrite-workspace-deps.mjs";

const versions = { "@chealt/a": "1.2.3", "@chealt/b": "0.4.0" };

describe("rewriteWorkspaceDeps", () => {
  test("replaces workspace ranges with real versions", () => {
    const pkg = {
      dependencies: { "@chealt/a": "workspace:*", other: "^1.0.0" },
      devDependencies: { "@chealt/b": "workspace:^" },
      peerDependencies: { "@chealt/a": "workspace:~" },
      optionalDependencies: { "@chealt/b": "workspace:>=0.1.0" },
    };
    const out = rewriteWorkspaceDeps(pkg, versions);
    expect(out.dependencies).toEqual({ "@chealt/a": "1.2.3", other: "^1.0.0" });
    expect(out.devDependencies).toEqual({ "@chealt/b": "^0.4.0" });
    expect(out.peerDependencies).toEqual({ "@chealt/a": "~1.2.3" });
    expect(out.optionalDependencies).toEqual({ "@chealt/b": ">=0.1.0" });
    expect(pkg.dependencies["@chealt/a"]).toBe("workspace:*");
  });

  test("throws for unknown workspace packages", () => {
    expect(() => rewriteWorkspaceDeps({ dependencies: { x: "workspace:*" } }, versions)).toThrow(
      /x/
    );
  });
});

describe("rewritePackageDir", () => {
  test("rewrites package.json in place using workspace versions", () => {
    const root = mkdtempSync(join(tmpdir(), "rwd-"));
    for (const [dir, pkg] of [
      ["a", { name: "@chealt/a", version: "1.2.3" }],
      ["c", { name: "@chealt/c", version: "0.0.1", dependencies: { "@chealt/a": "workspace:*" } }],
    ]) {
      mkdirSync(join(root, "packages", dir), { recursive: true });
      writeFileSync(join(root, "packages", dir, "package.json"), JSON.stringify(pkg));
    }
    expect(readWorkspaceVersions(root)).toEqual({ "@chealt/a": "1.2.3", "@chealt/c": "0.0.1" });
    rewritePackageDir(join(root, "packages", "c"), root);
    const written = JSON.parse(readFileSync(join(root, "packages", "c", "package.json"), "utf8"));
    expect(written.dependencies).toEqual({ "@chealt/a": "1.2.3" });
  });
});
