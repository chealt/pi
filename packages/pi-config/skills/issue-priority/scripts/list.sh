#!/usr/bin/env bash
# List open issues of a repository in pick-up order: Priority (Urgent, High,
# Medium, Low, none), then oldest first. Priority is an issue field, read via
# REST (`issue_field_values`); sub-issues without one inherit their parent's.
# Columns: number, effective priority (own or "<inherited>*"), created date,
# parent, open sub-issues, open PRs closing it, labels, title.
# Usage: list.sh [owner/repo]   (default: the current repository)
set -euo pipefail
repo="${1:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"

issues=$(gh api --paginate "repos/$repo/issues?state=open&per_page=100" |
  jq -s '[.[][] | select(.pull_request | not) | {
    number, title, created: .created_at[:10],
    labels: [.labels[].name],
    body_parent: ([(.body // "") | capture("(?m)^Parent: #(?<n>\\d+)").n | tonumber] | first),
    priority: ([.issue_field_values[]? | select(.issue_field_name == "Priority")
      | .single_select_option.name][0]),
    open_subs: ((.sub_issues_summary.total // 0) - (.sub_issues_summary.completed // 0))
  }]')

# parent of each sub-issue: number -> parent
parents=$(for n in $(jq -r '.[] | select(.open_subs > 0) | .number' <<<"$issues"); do
  gh api "repos/$repo/issues/$n/sub_issues?per_page=100" |
    jq -c --argjson p "$n" '.[] | select(.state == "open") | {(.number | tostring): $p}'
done | jq -s 'add // {}')
# fall back to a "Parent: #n" line in the body (issues filed before sub-issues)
parents=$(jq --argjson p "$parents" '$p + (map(select(.body_parent)
  | {(.number | tostring): .body_parent}) | add // {}) + $p' <<<"$issues")

# issues an open PR closes (Closes/Fixes/Resolves #n in its body)
prs=$(gh pr list -R "$repo" --state open --limit 200 --json number,body |
  jq '[.[] | .number as $pr | (.body // "")
    | [scan("(?i)(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s+#(\\d+)")[0]]
    | .[] | {issue: ., pr: $pr}] | group_by(.issue)
    | map({(.[0].issue): [.[].pr]}) | add // {}')

jq -r --argjson parents "$parents" --argjson prs "$prs" '
  (map({(.number | tostring): .}) | add) as $by
  | def prio($n): ($by[$n | tostring]) as $i
      | if $i.priority then $i.priority
        elif $parents[$n | tostring] then (prio($parents[$n | tostring]) | if . == "-" then . else rtrimstr("*") + "*" end)
        else "-" end;
    def rank: rtrimstr("*") | {"Urgent":0,"High":1,"Medium":2,"Low":3}[.] // 4;
  ([$parents | to_entries[] | select($by[.key]) | .value] | group_by(.) | map({(.[0] | tostring): length}) | add // {}) as $kids
  | map(. + {eff: prio(.number), open_subs: ([.open_subs, ($kids[.number | tostring] // 0)] | max)})
  | sort_by((.eff | rank), .created, .number)[]
  | [.number, .eff, .created, ($parents[.number | tostring] // "-"), .open_subs,
     (($prs[.number | tostring] // []) | map("#\(.)") | join(",")), (.labels | join(",")), .title]
  | @tsv' <<<"$issues"
