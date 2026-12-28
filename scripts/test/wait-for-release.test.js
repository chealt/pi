import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const waitForRelease = join(import.meta.dir, "..", "wait-for-release.sh");

const makeStubs = () => {
  const root = mkdtempSync(join(tmpdir(), "wait-for-release-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "$LOG"
case "$1 $2" in
  "run list")
    n=$(cat "$LOG.list" 2>/dev/null || echo 0)
    n=$((n + 1))
    echo "$n" > "$LOG.list"
    if [ "$n" -le "\${FAIL_LIST:-0}" ]; then
      echo 'Get "https://api.github.com/repos/chealt/pi/actions/workflows/harness-server.yml": dial tcp 20.29.134.17:443: i/o timeout' >&2
      exit 1
    fi
    echo 12345
    ;;
  "run watch")
    n=$(cat "$LOG.watch" 2>/dev/null || echo 0)
    n=$((n + 1))
    echo "$n" > "$LOG.watch"
    if [ "$n" -le "\${FAIL_WATCH:-0}" ]; then
      echo 'Get "https://api.github.com/repos/chealt/pi/actions/runs/12345": dial tcp 20.29.134.17:443: i/o timeout' >&2
      exit 1
    fi
    ;;
esac
`
  );
  writeFileSync(
    join(bin, "git"),
    `#!/usr/bin/env bash
echo "git $*" >> "$LOG"
`
  );
  writeFileSync(join(bin, "sleep"), "#!/usr/bin/env bash\nexit 0\n");
  for (const name of ["gh", "git", "sleep"]) {
    chmodSync(join(bin, name), 0o755);
  }
  return { root, bin, log: join(root, "log") };
};

const runWait = ({ bin, log }, env = {}) =>
  spawnSync("bash", [waitForRelease, "harness-server.yml"], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      LOG: log,
      GH_RETRY_DELAY: "0",
      GITHUB_REPOSITORY: "chealt/pi",
      GITHUB_SHA: "85b9ea1211ac4400969bbdf65e329475d1e6373a",
      ...env,
    },
  });

describe("wait-for-release.sh", () => {
  test("retries a transient GitHub API failure when listing runs", () => {
    const stubs = makeStubs();
    const result = runWait(stubs, { FAIL_LIST: "1" });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Waiting for harness-server.yml run 12345.");
    expect(result.stderr).toContain("gh run failed; retrying in 0s (1/4)");
    const log = readFileSync(stubs.log, "utf8");
    expect(log.match(/^run list /gm)?.length).toBe(2);
    expect(log).toContain("git pull --ff-only origin main");
  });

  test("retries a transient GitHub API failure while watching a run", () => {
    const stubs = makeStubs();
    const result = runWait(stubs, { FAIL_WATCH: "1" });

    expect(result.status).toBe(0);
    expect(result.stderr).toContain("gh run failed; retrying in 0s (1/4)");
    expect(readFileSync(stubs.log, "utf8").match(/^run watch /gm)?.length).toBe(2);
  });

  test("fails without pulling when the GitHub API stays unavailable", () => {
    const stubs = makeStubs();
    const result = runWait(stubs, { FAIL_LIST: "99" });

    expect(result.status).not.toBe(0);
    expect(readFileSync(stubs.log, "utf8").match(/^run list /gm)?.length).toBe(4);
    expect(readFileSync(stubs.log, "utf8")).not.toContain("git pull");
  });
});
