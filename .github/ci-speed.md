# Make CI faster

Make one change that makes the CI of this repository faster and keeps every
check.

1. Read `docs/CI.md` and `.github/workflows`, and measure the recent runs
   (`gh run list`, and `gh api repos/{owner}/{repo}/actions/runs/<id>/jobs`
   for the time of each job and step). Include the time that jobs wait for a
   runner.
2. Look for slow or serial steps, missing or useless caches, work that
   several jobs repeat, tests that wait for a fixed time, and jobs that run
   when nothing they check changed.
3. Make the one change with the largest saving that you can show with the
   measured times. Leave out changes that an open pull request already makes
   (`gh pr list`).

Keep every check and what it catches: do not skip, weaken or delete tests.
Follow the rules in `docs/CI.md`, such as one `check` job for each package,
and update it when the change makes it stale. Do not change the order of the
releases (`docs/RELEASING.md`). Run `bun run lint` and
`bun run format:check`. If no change has a clear saving, change nothing.

Do not commit or push: leave the changes in the working tree. End your reply
with the pull request description, in Markdown: the times you measured, the
change, the saving you expect, and why every check still catches the same.
