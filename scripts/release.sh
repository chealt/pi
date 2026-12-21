#!/usr/bin/env bash
# Run semantic-release for the package in the current directory, from the
# latest main. semantic-release does not release from a checkout that is
# behind main: it only logs that and exits 0. The first package in the release
# order has no wait-for-release.sh to fast-forward it, so fast-forward here,
# and treat that skip like a rejected push. If a commit landed on main while it
# ran, the release commit is rejected on push (before anything is tagged):
# - If a commit that triggers CI landed, skip: its own release run releases
#   every commit since the last tag, these included.
# - If only `[skip ci]` release commits of other packages landed, no run will
#   follow, so reset to the new main and release again.
# A failure while main did not move is a real failure.
# Usage: release.sh [semantic-release args...]
set -euo pipefail

attempts=3
for attempt in $(seq 1 "$attempts"); do
  git pull --ff-only origin main
  start="$(git rev-parse HEAD)"
  log="$(mktemp)"
  if bun run release "$@" 2>&1 | tee "$log" &&
    ! grep -q "is behind the remote one" "$log"; then
    exit 0
  fi

  git fetch origin main
  # Fail if main did not move, or if it moved because the release commit was
  # pushed and a later step (publish) failed. A skip did not create a release
  # commit, so HEAD is still start: let the landed commits decide below.
  if [ "$(git rev-parse origin/main)" = "$start" ]; then
    exit 1
  fi
  if [ "$(git rev-parse HEAD)" != "$start" ] &&
    git merge-base --is-ancestor HEAD origin/main; then
    exit 1
  fi

  landed="$(git log --format=%s "$start..origin/main")"
  if grep -qv '\[skip ci\]' <<<"$landed"; then
    echo "::notice::A commit landed on main during the release; its release run for $(git rev-parse --short origin/main) releases these changes."
    exit 0
  fi

  if [ "$attempt" -lt "$attempts" ]; then
    echo "::warning::Only release commits landed on main during the release; retrying on $(git rev-parse --short origin/main)."
    git reset --hard origin/main
  fi
done

echo "::error::main kept moving; gave up after $attempts attempts."
exit 1
