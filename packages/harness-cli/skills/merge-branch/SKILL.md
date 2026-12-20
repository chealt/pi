---
name: merge-branch
description: Bring a branch up to date with its base or resolve pull request conflicts by merging the base into it. Use whenever a branch is behind its base, a pull request has conflicts, or you are asked to update a branch.
---

# Merge a branch's base into it

1. `git fetch origin`
2. `git merge origin/<base>` (the pull request's base branch, usually `main`).
3. Resolve the conflicts, `git add` the files, then `git commit`.
   Use `git merge --abort` to start over.
4. Run the tests for what changed.
5. Push with `git push`. Do not rewrite the branch's history.
