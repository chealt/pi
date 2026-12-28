# Fix the flakiest end-to-end test

The list below has the `harness-ui` end-to-end tests that failed and then
passed on a retry in recent runs on `main`, the most frequent first, with
the runs and the error of a failed attempt.

1. Take the first test. Fix only that one.
2. Find why it sometimes fails: a race with the page, a fixed timeout,
   shared state, a real clock, or a dependency on the order of the tests.
   The error, the test and `gh run view <id> --log` show where to look. If
   the cause was already fixed after the last listed run, take the next test.
3. Fix the cause in the test. If the page has a real bug, fix the page. Do
   not retry, skip, weaken or delete the test, and do not make a timeout
   longer to hide the problem.
4. Run it many times to check the fix. In `packages/harness-ui`:
   `bunx playwright install --with-deps chromium`, then
   `bunx playwright test <file> --repeat-each 20`.

Follow `docs/TESTING_GUIDELINES.md`. Run `bun run lint` and
`bun run format:check`. If you do not find the cause, change nothing.

Do not commit or push: leave the changes in the working tree. End your reply
with the pull request description, in Markdown: the test, why it was flaky,
the fix, and how often you ran it.

## Flaky tests
