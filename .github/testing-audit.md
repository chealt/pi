# Audit the tests

Make the tests of this repository faster and more reliable, with the same
coverage. Read `docs/TESTING_GUIDELINES.md` first.

Look for:

- End-to-end tests (`packages/harness-ui/test/e2e`) that check logic a unit
  test can check in milliseconds. Move the check to a unit test. Keep the
  end-to-end tests of what a user finds, reads and does on the page.
- Unit tests that are slow, share state, depend on the order of the tests or
  on the locale of the machine, wait for a fixed time, or use a real clock.
- Two tests that check the same thing.

Fix one problem, or a few of the same kind, so that the pull request is easy
to review. Never drop a check without another test that catches the same
failure: break the code for a moment to see the new test fail. Run the tests
of the packages you change, `bun run lint` and `bun run format:check`. If
you find nothing worth a change, change nothing.

Do not commit or push: leave the changes in the working tree. End your reply
with the pull request description, in Markdown: the problem, the change, the
time before and after, and which test now catches each check you moved.
