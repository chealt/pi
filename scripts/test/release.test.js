import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const release = join(dirname(import.meta.dir), "release.sh");

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// A remote with a main branch, a work clone that releases from it, and a
// second clone that pushes a competing commit during the first attempt.
const setup = (releaseScript) => {
  const dir = mkdtempSync(join(tmpdir(), "release-"));
  const remote = join(dir, "remote.git");
  git(dir, "init", "--bare", "--quiet", remote);

  const clone = (name) => {
    const path = join(dir, name);
    git(dir, "clone", "--quiet", remote, path);
    git(path, "config", "user.name", "test");
    git(path, "config", "user.email", "test@example.com");
    return path;
  };

  const work = clone("work");
  git(work, "checkout", "--quiet", "-b", "main");
  const fake = join(work, "packages", "fake");
  mkdirSync(fake, { recursive: true });
  writeFileSync(
    join(fake, "package.json"),
    JSON.stringify({ name: "fake", version: "1.0.0", scripts: { release: "sh release.sh" } })
  );
  writeFileSync(join(fake, "release.sh"), releaseScript);
  chmodSync(join(fake, "release.sh"), 0o755);
  writeFileSync(join(work, "README.md"), "fake\n");
  git(work, "add", "--all");
  git(work, "commit", "--quiet", "-m", "chore: init");
  git(work, "push", "--quiet", "--set-upstream", "origin", "main");

  const competing = clone("competing");
  git(competing, "checkout", "--quiet", "-B", "main", "origin/main");

  return { dir, remote, work, competing };
};

const runRelease = ({ dir, work }, attempts = "3") => {
  const count = join(dir, "count");
  const result = spawnSync(release, ["packages/fake"], {
    cwd: work,
    encoding: "utf8",
    env: {
      ...process.env,
      RELEASE_COUNT: count,
      RELEASE_COMPETING: join(dir, "competing"),
      RELEASE_ATTEMPTS: attempts,
      RELEASE_RETRY_DELAY: "0",
    },
  });
  return { ...result, count };
};

// A release script that pushes to main, like @semantic-release/git.
const releaseScript = (body) => `#!/bin/sh
set -e
count="\${RELEASE_COUNT}"
attempt=$(cat "$count" 2>/dev/null || echo 0)
attempt=$((attempt + 1))
echo "$attempt" > "$count"
${body}
printf '{"name":"fake","version":"1.0.%s","scripts":{"release":"sh release.sh"}}' "$attempt" > package.json
git add --all
git commit --quiet -m "chore(release): $attempt [skip ci]"
git push --tags origin HEAD:main
`;

describe("release.sh", () => {
  test("retries when another release pushed to main first", () => {
    // The first attempt races a commit pushed from the other clone, so its
    // push is rejected; the second attempt releases on top of that commit.
    const { count, ...result } = runRelease(
      setup(
        releaseScript(`if [ "$attempt" -eq 1 ]; then
  cd "$RELEASE_COMPETING"
  git pull --quiet --ff-only origin main
  echo competing > competing.txt
  git add --all
  git commit --quiet -m "feat: competing"
  git push --quiet origin main
  cd - >/dev/null
fi`)
      )
    );

    expect(result.status).toBe(0);
    expect(readFileSync(count, "utf8").trim()).toBe("2");
    expect(result.stdout).toContain("Another release moved main; syncing and retrying.");
  });

  test("does not retry a failure that is not a rejected push", () => {
    const result = runRelease(
      setup(
        releaseScript(`echo "npm error notarget No matching version found" >&2
exit 1
`)
      )
    );

    expect(result.status).toBe(1);
    expect(readFileSync(result.count, "utf8").trim()).toBe("1");
    expect(result.stdout).not.toContain("Another release moved main");
  });
});
