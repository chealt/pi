#!/usr/bin/env bash
# Run semantic-release for a workspace package, retrying when another release
# pushes to main first.
#
# Each package has its own workflow. The release commits the changelog and
# version bump to main, after wait-for-release.sh fast-forwarded the checkout
# and while other packages (or a new push) can still push. Git then rejects
# HEAD:main for being behind. semantic-release tags only after that push, so
# nothing was tagged or published: fetch the new main, drop the local release
# commit and try again. See docs/RELEASING.md.
# Usage: release.sh <packageDir>
# Env: RELEASE_REPOSITORY_URL (default git@github.com:chealt/pi.git),
#      RELEASE_ATTEMPTS (default 5), RELEASE_RETRY_DELAY (default 3 seconds)
set -euo pipefail

package_dir="$1"
repository_url="${RELEASE_REPOSITORY_URL:-git@github.com:chealt/pi.git}"
attempts="${RELEASE_ATTEMPTS:-5}"
retry_delay="${RELEASE_RETRY_DELAY:-3}"
repo_root="$(git -C "$package_dir" rev-parse --show-toplevel)"
log="$(mktemp)"
trap 'rm -f "$log"' EXIT

# A rejected push of the release commit: the only failure worth retrying.
# Tagging and publishing run after that push, and retrying those could tag
# or publish twice, so let the workflow handle them.
is_push_race() {
  grep -Eq \
    '(rejected|fetch first|cannot lock ref).*HEAD -> main|HEAD -> main.*(rejected|fetch first|cannot lock ref)' \
    "$log"
}

attempt=1
while :; do
  echo "Releasing $package_dir (attempt $attempt/$attempts)."
  set +e
  (cd "$package_dir" && bun run release --repository-url "$repository_url") 2>&1 | tee "$log"
  status="${PIPESTATUS[0]}"
  set -e

  if [ "$status" -eq 0 ]; then
    exit 0
  fi

  if ! is_push_race; then
    exit "$status"
  fi

  if [ "$attempt" -ge "$attempts" ]; then
    echo "::error::Another release kept moving main; gave up after $attempts attempts."
    exit "$status"
  fi

  # The commit was rejected, so main does not contain it: throw it away and
  # release again from the main the other release left behind.
  echo "Another release moved main; syncing and retrying."
  git -C "$repo_root" fetch --quiet origin main
  git -C "$repo_root" reset --hard --quiet origin/main
  sleep "$(( attempt * retry_delay ))"
  attempt=$(( attempt + 1 ))
done
