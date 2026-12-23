---
name: rebase-branch
description: Bring a branch up to date with its base or resolve pull request conflicts by rebasing, never merging. Use whenever a branch is behind its base, a pull request has conflicts, or you are asked to update a branch.
---

# Rebase a branch onto its base

Keep history linear: rebase, do not merge the base into the branch.

1. `git fetch origin`
2. `git rebase origin/<base>` (the pull request's base branch, usually `main`).
3. For each conflicting commit: resolve the conflicts, `git add` the files, then
   `git rebase --continue`. Use `git rebase --abort` to start over.
4. Run the tests for what changed once the rebase finishes.
5. Push with `git push --force-with-lease`. Never use a plain `--force`.

If the branch is part of a GitHub stack (`gh stack view --json` lists it),
use `gh stack sync` (or `gh stack rebase`) instead: it rebases every branch
of the stack onto the one below it and pushes them together, so a pull
request squash-merged below doesn't leave its commits in the branches
above.
