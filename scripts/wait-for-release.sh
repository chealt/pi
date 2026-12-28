#!/usr/bin/env bash
# Wait for the previous package's workflow run on this commit to finish, then
# fast-forward to main, so releases run one at a time in dependency order and
# rewrite-workspace-deps.mjs pins the versions that were just released.
# Retry transient GitHub API failures, such as a runner timing out while
# connecting to api.github.com.
# Usage: wait-for-release.sh <previous-workflow-file>
# Needs GH_TOKEN, GITHUB_SHA and GITHUB_REPOSITORY.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

attempts="${GH_RETRY_ATTEMPTS:-4}"
delay="${GH_RETRY_DELAY:-10}"

gh_retry() {
  local attempt status
  for attempt in $(seq 1 "$attempts"); do
    if gh "$@"; then
      return 0
    else
      status=$?
    fi
    if [ "$attempt" -eq "$attempts" ]; then
      return "$status"
    fi
    echo "::warning::gh $1 failed; retrying in ${delay}s (${attempt}/${attempts})." >&2
    sleep "$delay"
  done
}

workflow="$1"
run_id=""
for _ in $(seq 1 30); do
  run_id="$(gh_retry run list --repo "$GITHUB_REPOSITORY" --workflow "$workflow" \
    --commit "$GITHUB_SHA" --event push --json databaseId \
    --jq '.[0].databaseId // empty')" || exit 1
  [ -n "$run_id" ] && break
  sleep "$delay"
done

if [ -z "$run_id" ]; then
  echo "::warning::No $workflow run for $GITHUB_SHA; releasing without waiting."
else
  echo "Waiting for $workflow run $run_id."
  if ! gh_retry run watch "$run_id" --repo "$GITHUB_REPOSITORY" --interval 15 --exit-status >/dev/null; then
    echo "::warning::$workflow run $run_id did not succeed; dependencies may pin older versions."
  fi
fi

"$script_dir/git-retry.sh" pull --ff-only origin main
