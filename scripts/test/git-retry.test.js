import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const retry = join(import.meta.dir, "..", "git-retry.sh");

const makeStub = () => {
  const root = mkdtempSync(join(tmpdir(), "git-retry-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const path = join(bin, "git");
  writeFileSync(
    path,
    `#!/usr/bin/env bash
set -euo pipefail
n=$(cat "$STATE" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$STATE"
echo "attempt $n $*"
if [ "$n" -lt "\${FAIL_UNTIL:-2}" ]; then
  echo "ssh: connect to host github.com port 22: Connection timed out" >&2
  exit 1
fi
`
  );
  chmodSync(path, 0o755);
  return { root, bin, state: join(root, "state") };
};

const runRetry = ({ root, bin, state }, env = {}) =>
  spawnSync("bash", [retry, "pull", "--ff-only", "origin", "main"], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      STATE: state,
      GIT_RETRY_DELAY: "0",
      ...env,
    },
  });

describe("git-retry.sh", () => {
  test("retries a transient git failure until it succeeds", () => {
    const repository = makeStub();
    const result = runRetry(repository);
    expect(result.status).toBe(0);
    expect(readFileSync(repository.state, "utf8").trim()).toBe("2");
    expect(result.stdout).toContain("attempt 2 pull --ff-only origin main");
    expect(result.stderr).toContain("retrying in 0s (1/4)");
  });

  test("gives up after four attempts", () => {
    const repository = makeStub();
    const result = runRetry(repository, { FAIL_UNTIL: "99" });
    expect(result.status).not.toBe(0);
    expect(readFileSync(repository.state, "utf8").trim()).toBe("4");
    expect(result.stderr).toContain("retrying in 0s (3/4)");
  });
});
