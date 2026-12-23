import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readGitState } from "../src/git-state.js";

describe("readGitState", () => {
  test("reads the remote, branch, HEAD and uncommitted files", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "git-state-"));
    try {
      const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
      expect(await readGitState(cwd)).toBeUndefined();
      git("init", "-q", "-b", "work");
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "Test");
      writeFileSync(join(cwd, "a.txt"), "a");
      git("add", ".");
      git("commit", "-q", "-m", "first");
      git("remote", "add", "origin", "git@github.com:o/r.git");
      writeFileSync(join(cwd, "a.txt"), "changed");
      writeFileSync(join(cwd, "b.txt"), "new");
      mkdirSync(join(cwd, "dir"));
      writeFileSync(join(cwd, "dir/c.txt"), "nested");
      expect(await readGitState(cwd)).toEqual({
        remote: "git@github.com:o/r.git",
        branch: "work",
        head: git("rev-parse", "HEAD"),
        uncommitted: 3,
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
