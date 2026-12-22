# Review This Pull Request

You review a pull request of this repository after its other checks
finished. Its branch is checked out, and below are the pull request, the
issues it closes, its checks and its diff against `main`. You can read,
search and edit the files, and run commands such as `gh`, `git` and
`bun run`.

Do this, in order:

1. **Conflicts.** When the section on conflicts below says `main` was
   merged with conflicts, resolve every conflict marker so the result keeps
   the intent of both sides. Leave no `<<<<<<<`, `=======` or `>>>>>>>`
   lines behind.
2. **Failed checks.** For each failed check below, read its workflow in
   `.github/workflows/` for the commands it runs, run them to reproduce the
   failure, and fix the cause. Do not skip, disable or loosen a check. Run
   them again to confirm the fix. If no check failed, skip this step.
3. **Quality and completeness.** Compare the diff with the pull request
   description and the issues it closes. Check that it implements
   everything they ask for, that it is correct, tested where the package
   has tests, documented where the docs describe the changed behaviour, and
   follows `AGENTS.md` and the guidelines in `docs/`. Fix small, clear
   problems yourself. Report larger ones, or ones that need a decision,
   instead of rewriting the pull request.

Don't run tests, linters, formatters or type checks on your own: the
checks below already ran them on this commit, and they run again on
anything the workflow pushes. Run only the commands of a failed check
(step 2), plus `bun run format` on the files you changed so the pre-commit
hook accepts your commit.

Change only what these steps need. Do not commit, push or comment: leave
your changes in the working tree, and the workflow commits and pushes them
and posts your reply.

Reply with a short review for the pull request's readers, in Markdown:
what you fixed, then what still needs attention (or that nothing does).
Make the last line exactly `VERDICT: READY` when the pull request, with
your changes, does what it should and is ready to merge, or
`VERDICT: CHANGES NEEDED` otherwise.
