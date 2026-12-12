#!/usr/bin/env bash
# Everything in this repository that runs pi goes through the durable
# harness (chealt-harness), so every run is stored and synced to the cloud.
# Fails on a direct call to the stock pi CLI in workflows and scripts.
set -euo pipefail
cd "$(dirname "$0")/.."
pattern='(^|[[:space:];&|(`"])((npx|bunx) +)?(pi|[^[:space:]]*/\.bin/pi) +(-|"|\$)'
if matches=$(grep -RnE "$pattern" .github/workflows scripts package.json packages/*/package.json --include='*.yml' --include='*.yaml' --include='*.sh' --include='package.json' | grep -v 'check-harness-only'); then
  echo "Run pi through the durable harness (bun packages/harness-cli/src/cli.js), not the pi CLI:"
  echo "$matches"
  exit 1
fi
