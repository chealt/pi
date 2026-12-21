# Agent instructions

## Commits and pull requests

Do not add a `Co-authored-by` trailer to a commit message or a pull
request description. Authorship stays with the person or automation that
made the change.

## Creating issues

Every new issue starts an Issue agent run (`.github/workflows/issue-agent.yml`)
unless it has the `artisan` label. When you create an issue that you or the
user will work on locally, create it with the label so that no agent picks it
up as well (`gh issue create --label artisan ...`). The workflow checks the
labels when the issue is opened, so adding the label afterwards does not stop
a run that has already started.

## Updating branches

Bring a branch up to date with `main` or resolve pull request conflicts by
rebasing (`git rebase origin/main`, then `git push --force-with-lease`).
Never merge `main` into a branch.
