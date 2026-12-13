#!/usr/bin/env bash
# Run semantic-release for the package in the current directory. If a commit
# landed on main while it ran, the release commit is rejected on push (before
# anything is tagged). That is not a failure: the newer commit's own release
# run releases these changes too, so skip. A failure while main did not move
# is a real failure.
# Usage: release.sh [semantic-release args...]
set -euo pipefail

start="$(git rev-parse HEAD)"
if bun run release "$@"; then
  exit 0
fi

git fetch origin main
# Fail if main did not move, or if it moved because the release commit was
# pushed and a later step (publish) failed.
if [ "$(git rev-parse origin/main)" = "$start" ] ||
  git merge-base --is-ancestor HEAD origin/main; then
  exit 1
fi

echo "::notice::main moved during the release; the release run for $(git rev-parse --short origin/main) releases these changes."
