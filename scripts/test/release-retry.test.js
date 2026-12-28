import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

// Each test creates and pushes several git repositories; 5 seconds is too
// short for that on a loaded CI runner.
setDefaultTimeout(30_000);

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

const runRelease = ({ root, work, bin }, env = {}) => {
  return spawnSync("bash", [release], {
    cwd: work,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      RELEASE_RETRY_DELAY: "0",
      STATE: join(root, "state"),
      ...env,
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
git commit -qm "chore(release): @chealt/a@1.2.0 [skip ci]"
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
      "chore(release): @chealt/a@1.2.0 [skip ci]"
    );
    expect(result.stdout).toContain("retrying in 0 seconds");
  });

  test("retries when the GitHub API is briefly unavailable while main did not move", () => {
    const repository = makeRepository();
    writeReleaseStub(
      repository.bin,
      `#!/usr/bin/env bash
set -euo pipefail
n=$(cat "$STATE" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$STATE"
if [ "$n" -eq 1 ]; then
  echo "RequestError [HttpError]: No server is currently available to service your request." >&2
  echo "  status: 503," >&2
  exit 1
fi
echo "release" >> file.txt
git config user.email release@example.com
git config user.name release-bot
git add file.txt
git commit -qm "chore(release): @chealt/a@1.2.0 [skip ci]"
git push -q origin HEAD:main
`
    );

    const result = runRelease(repository);

    expect(result.status).toBe(0);
    // The first attempt failed in verification, the second released from the same main.
    expect(state(repository)).toBe("2");
    expect(git(repository.remote, "rev-list", "--count", "main")).toBe("2");
    expect(git(repository.remote, "log", "--format=%s", "-1", "main")).toBe(
      "chore(release): @chealt/a@1.2.0 [skip ci]"
    );
    expect(result.stdout).toContain("GitHub API was unavailable");
  });

  test("fails after retrying when the GitHub API stays unavailable", () => {
    const repository = makeRepository();
    writeReleaseStub(
      repository.bin,
      `#!/usr/bin/env bash
set -euo pipefail
n=$(cat "$STATE" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$STATE"
echo "RequestError [HttpError]: No server is currently available to service your request." >&2
echo "  status: 503," >&2
exit 1
`
    );

    const result = runRelease(repository);

    expect(result.status).not.toBe(0);
    expect(state(repository)).toBe("4");
    expect(git(repository.remote, "rev-list", "--count", "main")).toBe("1");
    expect(result.stdout).toContain("gave up after 4 attempts");
  });

  test("retries when the SSH connection times out while main did not move", () => {
    const repository = makeRepository();
    writeReleaseStub(
      repository.bin,
      `#!/usr/bin/env bash
set -euo pipefail
n=$(cat "$STATE" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$STATE"
if [ "$n" -eq 1 ]; then
  echo "ssh: connect to host github.com port 22: Connection timed out" >&2
  echo "fatal: Could not read from remote repository." >&2
  exit 1
fi
echo "release" >> file.txt
git config user.email release@example.com
git config user.name release-bot
git add file.txt
git commit -qm "chore(release): @chealt/a@1.2.0 [skip ci]"
git push -q origin HEAD:main
`
    );

    const result = runRelease(repository);

    expect(result.status).toBe(0);
    expect(state(repository)).toBe("2");
    expect(git(repository.remote, "rev-list", "--count", "main")).toBe("2");
    expect(result.stdout).toContain("Could not reach GitHub");
  });

  test("deletes the local tag from a failed attempt before retrying", () => {
    const repository = makeRepository();
    writeReleaseStub(
      repository.bin,
      `#!/usr/bin/env bash
set -euo pipefail
n=$(cat "$STATE" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$STATE"
echo "release" >> file.txt
git config user.email release@example.com
git config user.name release-bot
git add file.txt
git commit -qm "chore(release): @chealt/a@1.2.0 [skip ci]"
git tag harness-cli-v1.2.0
if [ "$n" -eq 1 ]; then
  echo "ssh: connect to host github.com port 22: Connection timed out" >&2
  exit 1
fi
git push -q origin HEAD:main
git push -q origin refs/tags/harness-cli-v1.2.0
`
    );

    const result = runRelease(repository);

    expect(result.status).toBe(0);
    expect(state(repository)).toBe("2");
    expect(git(repository.work, "tag", "--list", "harness-cli-v1.2.0")).toBe("harness-cli-v1.2.0");
    expect(git(repository.remote, "tag", "--list", "harness-cli-v1.2.0")).toBe(
      "harness-cli-v1.2.0"
    );
  });

  test("retries on the new main when another release lands while it runs", () => {
    const repository = makeRepository();
    const other = join(repository.root, "other");
    execFileSync("git", ["clone", "-q", repository.remote, other]);
    git(other, "config", "user.email", "other@example.com");
    git(other, "config", "user.name", "other");
    writeReleaseStub(
      repository.bin,
      `#!/usr/bin/env bash
set -euo pipefail
n=$(cat "$STATE" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$STATE"
if [ "$n" -eq 1 ]; then
  # Another package's release commits to main while this release runs, so
  # semantic-release finds the checkout behind main and skips publishing.
  git -C "$OTHER" pull -q origin main
  echo "other release" >> "$OTHER/file.txt"
  git -C "$OTHER" commit -qam "chore(release): @chealt/b@1.1.0 [skip ci]"
  git -C "$OTHER" push -q origin HEAD:main
  echo "The local branch main is behind the remote one, therefore a new version won't be published."
  exit 0
fi
echo "release" >> file.txt
git config user.email release@example.com
git config user.name release-bot
git add file.txt
git commit -qm "chore(release): @chealt/a@1.2.0 [skip ci]"
git push -q origin HEAD:main
`
    );

    const result = runRelease(repository, { OTHER: other });

    expect(result.status).toBe(0);
    // The first attempt skipped, the second released from the new main.
    expect(state(repository)).toBe("2");
    expect(git(repository.remote, "rev-list", "--count", "main")).toBe("3");
    expect(git(repository.remote, "log", "--format=%s", "-1", "main")).toBe(
      "chore(release): @chealt/a@1.2.0 [skip ci]"
    );
    expect(result.stdout).toContain("Only release commits landed on main");
  });

  test("fails when the release commit landed but a later step failed", () => {
    const repository = makeRepository();
    writeReleaseStub(
      repository.bin,
      `#!/usr/bin/env bash
set -euo pipefail
echo "release" >> file.txt
git config user.email release@example.com
git config user.name release-bot
git add file.txt
git commit -qm "chore(release): @chealt/a@1.2.0 [skip ci]"
git push -q origin HEAD:main
echo "npm publish failed" >&2
exit 1
`
    );

    const result = runRelease(repository);

    expect(result.status).not.toBe(0);
    // The release commit landed, so it is not retried from the same main.
    expect(git(repository.remote, "rev-list", "--count", "main")).toBe("2");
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
