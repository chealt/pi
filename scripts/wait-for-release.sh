#!/usr/bin/env bash
# Wait for the previous package's workflow run on this commit to finish, then
# fast-forward to main, so releases run one at a time in dependency order and
# rewrite-workspace-deps.mjs pins the versions that were just released.
# Usage: wait-for-release.sh <previous-workflow-file>
# Needs GH_TOKEN, GITHUB_SHA and GITHUB_REPOSITORY.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

workflow="$1"
run_id=""
for _ in $(seq 1 30); do
  run_id="$(gh run list --repo "$GITHUB_REPOSITORY" --workflow "$workflow" \
    --commit "$GITHUB_SHA" --event push --json databaseId \
    --jq '.[0].databaseId // empty')"
  [ -n "$run_id" ] && break
  sleep 10
done

if [ -z "$run_id" ]; then
  echo "::warning::No $workflow run for $GITHUB_SHA; releasing without waiting."
else
  echo "Waiting for $workflow run $run_id."
  if ! gh run watch "$run_id" --repo "$GITHUB_REPOSITORY" --interval 15 --exit-status >/dev/null; then
    echo "::warning::$workflow run $run_id did not succeed; dependencies may pin older versions."
  fi
fi

"$script_dir/git-retry.sh" pull --ff-only origin main
