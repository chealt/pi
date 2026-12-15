#!/usr/bin/env bash
# Take the @ui screenshots on a base commit (main) and copy them into a
# visual-baseline directory, for when none were uploaded for that commit.
#
# Usage: visual-base-screenshots.sh <base-sha> <target-dir>
set -uo pipefail

if [ "$#" -ne 2 ]; then
  echo "Usage: $0 <base-sha> <target-dir>" >&2
  exit 2
fi

BASE=$1
target=$(mkdir -p "$2" && cd "$2" && pwd)
worktree="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/base"

set -e
git worktree add --detach "$worktree" "$BASE"
(cd "$worktree" && bun install --frozen-lockfile)
cd "$worktree/packages/harness-ui"
set +e

# Every screenshot is new here, so leave out Playwright's "A snapshot
# doesn't exist" line for each. grep exits 1 when it filters every line,
# so take Playwright's status, not the pipeline's.
VISUAL_COMPARE=1 bun run test:e2e -- --update-snapshots=all --grep @ui --pass-with-no-tests 2>&1 \
  | grep -v "A snapshot doesn't exist at"
status=${PIPESTATUS[0]}

cp -R visual-baseline/. "$target/" 2>/dev/null || true

# Failing and taking none means main itself is broken: fail, rather than
# report every screenshot as new.
if [ "$status" -ne 0 ] && [ -z "$(ls -A "$target")" ]; then
  echo "::error::main's $BASE took no screenshots: its @ui tests fail there. Fix main first."
  exit 1
fi
