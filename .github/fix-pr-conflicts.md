# Resolve Conflicts in This Pull Request

`main` changed after this pull request was opened, and its branch now
conflicts with its base branch. The pull request's branch is checked out,
and below are the pull request, the issues it closes and the conflicting
files. You can read, search and edit the files, and run commands such as
`git`, `gh` and `bun run`.

Rebase the branch onto its base: `git rebase origin/<base>`, with the base
named below. For each commit the rebase stops at, resolve every conflict so
the result keeps the intent of both sides, `git add` the files and
`git rebase --continue`, until it finishes. Read the commits and files on
both sides when the right resolution isn't obvious. Leave no `<<<<<<<`,
`=======` or `>>>>>>>` lines behind. Never merge the base (or `main`) into
the branch, and never leave the rebase unfinished: if you can't resolve it,
run `git rebase --abort` and say so in your reply.

After the rebase, run `bun run format`, and when you changed Markdown, run
`bun run lint:md`, so the pre-commit hook accepts any remaining changes.
Don't run the full tests or linters: the pull request's checks run again on
what the workflow pushes.

Apart from the commits the rebase makes, do not commit, and never push or
comment: leave your other changes in the working tree, and the workflow
commits and force-pushes the rebased branch with a lease on the commit it
checked. End your reply with a short summary of the resolution, for the run
summary.
