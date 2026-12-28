import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitIn, sameUiCommits } from "../scripts/visual-baseline.js";

const PATHSPECS = [":(top,glob)packages/ui/**"];

let dir;
let git;

// Commits `files` (path to contents) and returns the commit.
const commit = async (files) => {
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), contents);
  }
  git("add", "-A");
  const { status, stderr } = git(
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "-m",
    "test"
  );
  if (status !== 0) {
    throw new Error(stderr);
  }
  return git("rev-parse", "HEAD").stdout.trim();
};

const manifest = (version, dependencies = {}) =>
  JSON.stringify({ name: "ui", version, dependencies });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "visual-baseline-"));
  git = gitIn(dir);
  git("init", "-q");
});

afterEach(() => rm(dir, { recursive: true, force: true }));

describe("the commits whose baselines a commit can use", () => {
  test("go back past releases and other packages, up to the last UI change", async () => {
    await commit({ "packages/ui/package.json": manifest("1.0.0"), "packages/ui/a.js": "1" });
    const change = await commit({ "packages/ui/a.js": "2" });
    const release = await commit({
      "packages/ui/package.json": manifest("1.1.0"),
      "packages/ui/CHANGELOG.md": "# 1.1.0",
    });
    const other = await commit({ "packages/cli/b.js": "1" });

    expect(sameUiCommits(other, PATHSPECS, git)).toEqual([other, release, change]);
  });

  test("stop at a changed dependency", async () => {
    await commit({ "packages/ui/package.json": manifest("1.0.0") });
    const upgrade = await commit({
      "packages/ui/package.json": manifest("1.0.1", { astro: "7.0.0" }),
    });

    expect(sameUiCommits(upgrade, PATHSPECS, git)).toEqual([upgrade]);
  });
});
