#!/usr/bin/env bash
# Run a git command that talks to the network, retrying transient failures such
# as a runner timing out while connecting to github.com.
# Usage: git-retry.sh <git args...>
set -euo pipefail

attempts="${GIT_RETRY_ATTEMPTS:-4}"
delay="${GIT_RETRY_DELAY:-10}"

for attempt in $(seq 1 "$attempts"); do
  if git "$@"; then
    exit 0
  else
    status=$?
  fi
  if [ "$attempt" -eq "$attempts" ]; then
    exit "$status"
  fi
  echo "::warning::git $1 failed; retrying in ${delay}s (${attempt}/${attempts})." >&2
  sleep "$delay"
done
