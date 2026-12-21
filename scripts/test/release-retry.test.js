import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const release = join(import.meta.dir, "..", "release.sh");

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

// A local repository with a bare "origin" so release.sh can pull, commit and
// push without network access.
const makeRepository = () => {
  const root = mkdtempSync(join(tmpdir(), "release-"));
  const remote = join(root, "remote.git");
  const work = join(root, "work");
  const bin = join(root, "bin");
  mkdirSync(bin);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  git(work, "remote", "add", "origin", remote);
  git(work, "config", "user.email", "test@example.com");
  git(work, "config", "user.name", "test");
  writeFileSync(join(work, "file.txt"), "base\n");
  git(work, "add", "file.txt");
  git(work, "commit", "-qm", "feat: base");
  git(work, "push", "-q", "-u", "origin", "main");
  return { root, remote, work, bin };
};

// Stand in for `bun run release`. $STATE counts the attempts so the stub can
// fail the first push like a protected branch and succeed afterwards.
const writeReleaseStub = (bin, script) => {
  const path = join(bin, "bun");
  writeFileSync(path, script);
  chmodSync(path, 0o755);
};

const runRelease = ({ root, work, bin }) => {
  return spawnSync("bash", [release], {
    cwd: work,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      RELEASE_RETRY_DELAY: "0",
      STATE: join(root, "state"),
    },
  });
};

const state = ({ root }) => readFileSync(join(root, "state"), "utf8").trim();

describe("release.sh", () => {
  test("retries a protected branch rejection while main did not move", () => {
    const repository = makeRepository();
    writeReleaseStub(
      repository.bin,
      `#!/usr/bin/env bash
set -euo pipefail
n=$(cat "$STATE" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$STATE"
echo "release $n" >> file.txt
git config user.email release@example.com
git config user.name release-bot
git add file.txt
git commit -qm "chore(release): 1.2.0 [skip ci]"
if [ "$n" -eq 1 ]; then
  echo "remote: error: GH006: Protected branch update failed for refs/heads/main." >&2
  echo " ! [remote rejected] HEAD -> main (protected branch hook declined)" >&2
  exit 1
fi
git push -q origin HEAD:main
`
    );

    const result = runRelease(repository);

    expect(result.status).toBe(0);
    // The first attempt was rejected, the second released from the same main.
    expect(state(repository)).toBe("2");
    expect(git(repository.remote, "rev-list", "--count", "main")).toBe("2");
    expect(git(repository.remote, "log", "--format=%s", "-1", "main")).toBe(
      "chore(release): 1.2.0 [skip ci]"
    );
    expect(result.stdout).toContain("retrying in 0 seconds");
  });

  test("does not retry a failure that is not a rejected push", () => {
    const repository = makeRepository();
    writeReleaseStub(
      repository.bin,
      `#!/usr/bin/env bash
echo "verifyRelease failed" >&2
exit 1
`
    );

    const result = runRelease(repository);

    expect(result.status).not.toBe(0);
    // Nothing was committed or pushed, and the failure was not treated as a
    // transient protected branch rejection.
    expect(git(repository.remote, "rev-list", "--count", "main")).toBe("1");
    expect(result.stdout).not.toContain("retrying");
  });
});
