# Cut wasted AI effort

You are improving how AI agents work in this repository: the issue agent,
the PR review, local agent sessions and the checks they have to pass. The
digest below lists the effort wasted since the last run: checks that
failed on pull requests, review findings that asked for changes, and the
rework commits that followed. Every failed check and every review round
costs an agent another run.

## What to do

1. Read the digest and find the patterns: the same kind of failure or
   finding on two or more pull requests (or twice on one). One-offs and
   flaky infrastructure (a runner that died, a network error) are not
   patterns. Open the linked pull requests, comments and files when the
   digest doesn't say enough.
2. For each pattern, find why the agent didn't get it right the first time,
   and make the smallest change that prevents it next time. In order of
   preference:
   - A check that catches it before a push, so no review is needed: a lint
     rule, a formatting step, a test, or a hook in `.githooks`.
   - Guidance where agents read it at the right moment: a skill in
     `packages/pi-config/skills` or `packages/harness-cli/skills` (extend
     the matching one before adding a new one; a new skill needs a `name`
     and a `description` that says when to use it), `AGENTS.md`, or the
     guideline in `docs/` that the check reviews against.
   - A clearer prompt for the workflow that produced the finding
     (`.github/*.md`), when its findings were wrong or vague.
3. Change nothing for patterns the repository already prevents, and change
   nothing at all if no pattern repeats. Don't fix the pull requests
   themselves.

Keep each change small, in the style of the files around it, and run the
lint, formatting and tests of what you change (`bun run lint`,
`bun run format:check`, the package's `bun run test`). Do not commit or
push: leave the changes in the working tree.

End your reply with the pull request description: for each pattern, one
short paragraph with what went wrong (with links from the digest as
evidence) and what you changed to prevent it. Say which patterns you left
alone and why.

## Digest
