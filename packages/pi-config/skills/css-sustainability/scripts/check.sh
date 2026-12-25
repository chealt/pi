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
# Compare the working tree with the branch point, so uncommitted and
# untracked changes are checked too, not only committed ones.
base=$(git merge-base "$BASE" HEAD 2>/dev/null || printf '%s' "$BASE")
untracked=$(git ls-files --others --exclude-standard)
changed=$(git diff --name-only "$base")
if [ -n "$untracked" ]; then
  changed=$(printf '%s\n%s\n' "$changed" "$untracked")
fi
if ! printf '%s\n' "$changed" | grep -qE '\.css$'; then
  echo "No CSS changes against $BASE."; exit 0
fi
{
  cat .github/css-sustainability-check.md
  printf '\n## Changed files\n\n```\n'
  git diff --name-status "$base" || true
  if [ -n "$untracked" ]; then
    printf '%s\n' "$untracked" | while IFS= read -r file; do
      printf '??\t%s\n' "$file"
    done
  fi
  printf '```\n\n## Diff\n\n```diff\n'
  {
    git diff --unified=2 "$base" || true
    if [ -n "$untracked" ]; then
      printf '%s\n' "$untracked" | while IFS= read -r file; do
        git diff --no-index --unified=2 -- /dev/null "$file" || true
      done
    fi
  } > "$tmp/pr.diff"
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
