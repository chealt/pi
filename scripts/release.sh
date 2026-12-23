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
# GitHub can also reject the release commit on its own with a protected branch
# error while main did not move (the deploy key's ruleset bypass can lag a
# ruleset change, or another process can briefly hold the branch). Nothing is
# tagged or published before the release commit is pushed, so that attempt left
# no trace on main and can be retried from the same commit.
# The GitHub API can also be briefly unavailable (for example a 503 during
# semantic-release's verification), and the SSH connection can time out. Both
# fail before anything is committed or tagged, so retry those too from the
# same commit.
# A failure while main did not move is otherwise a real failure.
# Usage: release.sh [semantic-release args...]
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

attempts=4
# Give a transient GitHub failure time to clear between retries.
retry_delay="${RELEASE_RETRY_DELAY:-60}"
rejected_push='protected branch hook declined|GH006: Protected branch update failed'
transient_github='No server is currently available to service your request|status: (500|502|503|504)'
transient_git='ssh: connect to host|Connection timed out|Connection reset by peer|Could not resolve host|Network is unreachable|Could not read from remote repository|RPC failed|early EOF'

# Start the next attempt from the same main. semantic-release commits and tags
# locally before it pushes, so drop any tag it created for the failed attempt.
reset_to_start() {
  local start="$1"
  local tag
  if [ "$(git rev-parse HEAD)" != "$start" ]; then
    while IFS= read -r tag; do
      [ -n "$tag" ] && git tag -d "$tag" >/dev/null
    done < <(git tag --points-at HEAD)
  fi
  git reset --hard "$start"
}

for attempt in $(seq 1 "$attempts"); do
  "$script_dir/git-retry.sh" pull --ff-only origin main
  start="$(git rev-parse HEAD)"
  log="$(mktemp)"
  if bun run release "$@" 2>&1 | tee "$log" &&
    ! grep -q "is behind the remote one" "$log"; then
    exit 0
  fi

  "$script_dir/git-retry.sh" fetch origin main
  # Fail if main did not move, or if it moved because the release commit was
  # pushed and a later step (publish) failed. When nothing was committed HEAD
  # is still at $start, so an ancestor HEAD means another commit landed while
  # this release ran; that case is handled below.
  if [ "$(git rev-parse origin/main)" = "$start" ] ||
    { [ "$(git rev-parse HEAD)" != "$start" ] &&
      git merge-base --is-ancestor HEAD origin/main; }; then
    if [ "$(git rev-parse origin/main)" = "$start" ] &&
      [ "$attempt" -lt "$attempts" ] &&
      grep -Eqi "$rejected_push" "$log"; then
      echo "::warning::GitHub rejected the release push on $(git rev-parse --short "$start") while main did not move; retrying in $retry_delay seconds."
      # The attempt committed the changelog and version locally but did not
      # push or tag them, so start the next attempt from the same main.
      reset_to_start "$start"
      sleep "$retry_delay"
      continue
    fi
    if [ "$(git rev-parse origin/main)" = "$start" ] &&
      [ "$attempt" -lt "$attempts" ] &&
      grep -Eqi "$transient_github" "$log"; then
      echo "::warning::GitHub API was unavailable while releasing $(git rev-parse --short "$start") while main did not move; retrying in $retry_delay seconds."
      # semantic-release failed before committing or tagging anything, so start
      # the next attempt from the same main.
      reset_to_start "$start"
      sleep "$retry_delay"
      continue
    fi
    if [ "$(git rev-parse origin/main)" = "$start" ] &&
      [ "$attempt" -lt "$attempts" ] &&
      grep -Eqi "$transient_git" "$log"; then
      echo "::warning::Could not reach GitHub while releasing $(git rev-parse --short "$start") while main did not move; retrying in $retry_delay seconds."
      reset_to_start "$start"
      sleep "$retry_delay"
      continue
    fi
    if grep -Eqi "$rejected_push" "$log"; then
      echo "::error::GitHub rejected the release push on $(git rev-parse --short "$start"). The release deploy key must be a bypass actor of the main ruleset (docs/RELEASING.md)."
    fi
    if [ "$(git rev-parse origin/main)" = "$start" ] &&
      grep -Eqi "$transient_github" "$log"; then
      echo "::error::GitHub API was unavailable while releasing $(git rev-parse --short "$start"); gave up after $attempts attempts."
    fi
    if [ "$(git rev-parse origin/main)" = "$start" ] &&
      grep -Eqi "$transient_git" "$log"; then
      echo "::error::Could not reach GitHub while releasing $(git rev-parse --short "$start"); gave up after $attempts attempts."
    fi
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

echo "::error::No release after $attempts attempts; main kept moving, GitHub kept rejecting the push, or the GitHub API was unavailable."
exit 1
