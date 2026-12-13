#!/usr/bin/env bash
# Run semantic-release for the package in the current directory, retrying when
# main moved while it ran. The release commit is then rejected on push (before
# anything is tagged), so reset to the new main and release again. A failure
# while main did not move is a real failure and is not retried.
# Usage: release.sh [semantic-release args...]
set -euo pipefail

attempts=3
for attempt in $(seq 1 "$attempts"); do
  start="$(git rev-parse HEAD)"
  if bun run release "$@"; then
    exit 0
  fi

  git fetch origin main
  # Not retried: main did not move, or it moved because the release commit
  # was pushed and a later step (publish) failed.
  if [ "$(git rev-parse origin/main)" = "$start" ] ||
    git merge-base --is-ancestor HEAD origin/main; then
    exit 1
  fi
  if [ "$attempt" -lt "$attempts" ]; then
    echo "::warning::main moved during the release; retrying on $(git rev-parse --short origin/main)."
    git reset --hard origin/main
  fi
done

echo "::error::main kept moving; gave up after $attempts attempts."
exit 1
