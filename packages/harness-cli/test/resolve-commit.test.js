import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitResolver } from "../src/resolve-commit.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

describe("commitResolver", () => {
  test("resolves an abbreviated SHA to the full one, and unknown ones to undefined", () => {
    const dir = mkdtempSync(join(tmpdir(), "resolve-commit-"));
    try {
      git(dir, "init", "-q");
      git(
        dir,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "x"
      );
      const sha = git(dir, "rev-parse", "HEAD");
      const resolve = commitResolver(dir);
      expect(resolve(sha.slice(0, 7))).toBe(sha);
      expect(resolve("0000000")).toBeUndefined();
      expect(commitResolver(join(dir, "missing"))(sha.slice(0, 7))).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
