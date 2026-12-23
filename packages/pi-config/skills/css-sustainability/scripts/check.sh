#!/usr/bin/env bash
# Runs the CSS sustainability check locally, as
# .github/workflows/css-sustainability-check.yml does in CI.
# Uses Radius credentials by default; override the model with CSS_CHECK_MODEL.
# Usage (from the repository root): check.sh [base-ref, default origin/main]
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
BASE="${1:-origin/main}"
tmp=$(mktemp -d)
git fetch -q origin "${BASE#origin/}" || true
if ! git diff --name-only "$BASE...HEAD" | grep -qE '\.css$'; then
  echo "No CSS changes against $BASE."; exit 0
fi
{
  cat .github/css-sustainability-check.md
  printf '\n## Changed files\n\n```\n'
  git diff --name-status "$BASE...HEAD"
  printf '```\n\n## Diff\n\n```diff\n'
  git diff --unified=2 "$BASE...HEAD" > "$tmp/pr.diff"
  head -c 60000 "$tmp/pr.diff"
  printf '\n```\n'
} > "$tmp/prompt.md"
bun packages/harness-cli/src/cli.js \
  --store "$tmp/harness" \
  --model "${CSS_CHECK_MODEL:-radius/deepseek-v4.1-flash}" \
  --thinking low \
  --tools read,grep,find,ls \
  --output "$tmp/report.md" \
  < "$tmp/prompt.md" > /dev/null
cat "$tmp/report.md"
verdict=$(grep -oE 'VERDICT: (OK|CHANGES NEEDED)' "$tmp/report.md" 2>/dev/null | tail -n 1 || true)
[ "$verdict" = "VERDICT: OK" ]
