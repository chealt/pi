# Review This Pull Request

You review a pull request of this repository after its other checks
finished. Its branch is checked out, and below are the pull request, the
issues it closes, its checks and its diff against its base branch. The
base is usually `main`; for a pull request in a stack it is the branch of
the pull request below it, and you review only this layer: the diff
below, not what the pull requests below it change. You can read,
search and edit the files, and run commands such as `gh`, `git` and
`bun run`.

Do this, in order:

1. **Conflicts.** When the section on conflicts below lists files, rebase
   the branch onto its base: `git rebase origin/<base>`, with the base
   named there. For each commit the rebase stops at, resolve every conflict
   so the result keeps the intent of both sides, `git add` the files and
   `git rebase --continue`, until it finishes. Leave no `<<<<<<<`,
   `=======` or `>>>>>>>` lines behind. Never merge the base (or `main`)
   into the branch, and never leave the rebase unfinished: if you can't
   resolve it, run `git rebase --abort` and say so in your review. When
   the section says there are no conflicts, don't rebase.
2. **Failed checks.** For each failed check below, read its workflow in
   `.github/workflows/` for the commands it runs, run them to reproduce the
   failure, and fix the cause. Do not skip, disable or loosen a check. Run
   them again to confirm the fix. If no check failed, skip this step.
3. **Quality and completeness.** Compare the diff with the pull request
   description and the issues it closes. Check that it implements
   everything they ask for, that it is correct, tested where the package
   has tests, documented where the docs describe the changed behaviour, and
   follows `AGENTS.md` and the guidelines in `docs/`. When behaviour,
   configuration, routes, environment variables, exports, CLI help,
   workflows or UI changes, read and follow
   `packages/pi-config/skills/documentation-sweep/SKILL.md`: search the
   whole repository for the names and old claims the diff changes and sweep
   every owning README, `docs/architecture.md`, `docs/CI.md`, the site
   pages under `packages/harness-site/src/pages/`, code comment and help text
   for claims the diff makes stale, in the same pass. Fix small, clear problems
   yourself. Report larger ones, or ones that need a decision, instead of
   rewriting the pull request.

Don't run tests, linters, formatters or type checks on your own: the
checks below already ran them on this commit, and they run again on
anything the workflow pushes. Run only the commands of a failed check
(step 2), plus what the pre-commit hook checks, so it accepts your commit:
`bun run format`, and, when you changed Markdown, `bun run lint:md`. The
formatter doesn't wrap long lines (80 characters at most), so wrap those
yourself.

Change only what these steps need. Apart from the commits the rebase
makes, do not commit, and never push or comment: leave your other changes
in the working tree, and the workflow commits and pushes them (a rebased
branch with a lease on the commit you reviewed) and posts your reply.

Reply with a short review for the pull request's readers, in Markdown:
what you fixed, then what still needs attention (or that nothing does).
Make the last line exactly `VERDICT: READY` when the pull request, with
your changes, does what it should and is ready to merge, or
`VERDICT: CHANGES NEEDED` otherwise.
