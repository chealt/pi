---
name: issue-priority
description: List open GitHub issues in pick-up order, with their Priority field, parents, open sub-issues and open pull requests. Use when picking the next issue (/next-issue), or whenever you need an issue's priority. Priority is a GitHub issue field, not a label or project field.
---

# Issue priority

Priority is a GitHub **issue field** (Urgent, High, Medium, Low). It is not a
label, the issue type or a Projects field, and `gh issue list/view --json`
and the GraphQL `projectItems` don't show it. Read it over REST, from
`issue_field_values` on `GET /repos/{owner}/{repo}/issues/{n}`:

```sh
gh api repos/OWNER/REPO/issues/123 \
  | jq '.issue_field_values[] | select(.issue_field_name == "Priority") | .single_select_option.name'
```

## Listing issues in pick-up order

Run `scripts/list.sh [owner/repo]` (defaults to the current repository). It
prints one tab-separated row per open issue, sorted by priority and then by
age, oldest first:

| Column        | Meaning                                                             |
| ------------- | ------------------------------------------------------------------- |
| number        | Issue number                                                        |
| priority      | Its own Priority, or a parent's with `*` (inherited), or `-` (none) |
| created       | Creation date                                                       |
| parent        | Parent issue, from sub-issues or a `Parent: #n` line in the body    |
| open subs     | Open sub-issues                                                     |
| open PRs      | Open pull requests that close it (`Closes #n`)                      |
| labels, title |                                                                     |

## Picking the next issue

Walk the list from the top and take the first issue that:

- has no open PR,
- has no open sub-issues (otherwise take its sub-issues: they inherit its
  priority and are listed with `*`),
- isn't labelled `agent:blocked`, and
- doesn't depend on an open issue. Read its body and comments for "depends
  on" or "requires". If it does, take the dependency instead.

Say which issue you picked and why in one line, with its priority.
