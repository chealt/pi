# CI

Each package has its own workflows. A workflow belongs to the package it
checks, releases or deploys, never to a task shared across packages, and a
package's release and deploy work stays in the workflow that already checks
it, as jobs that run after its checks pass. There are no separate release or
deploy workflows.

A package workflow runs its lint, formatting and tests as steps of one
`check` job, which first detects whether the package changed. Don't split
them into jobs: each takes seconds, but every job waits for one of the few
runners the organization gets at a time, so more jobs make every pull request
slower. Only the harness-ui end-to-end tests, which take minutes, have a job
of their own.

- `.github/workflows/<package>.yml` — lint, formatting and unit tests for
  each of `packages/harness`, `packages/harness-*`, `packages/harness-ui-components`
  and `packages/harness-ui` (which also runs `astro check` and the
  Cloudflare build). Each runs only when the package or a workspace package
  it depends on changed. The workflows of published packages also hold
  their release: changelog, GitHub release and npm publish (see
  [Releasing](RELEASING.md)). The workflows of deployed packages,
  `harness-cloud.yml`, `harness-ui.yml` (app.harness.chealt.com) and
  `harness-site.yml` (harness.chealt.com), also hold a `deploy` job that
  deploys the package's Worker to Cloudflare on pushes to `main`
- `.github/workflows/issue-agent-ci.yml` — lint, formatting and unit tests
  for `packages/issue-agent`
- `.github/workflows/issue-agent.yml` — the issue workflow itself, which
  runs on `issues.opened`, and on `issues.unlabeled` when `agent:blocked`
  is removed. Only one run of it goes at a time. Issues labelled `artisan`
  (work done by a human or a local agent session) never start it
- `.github/workflows/issue-agent-blocked-sweep.yml` — on every push to main,
  the durable harness re-checks each `agent:blocked` issue against its block
  reason, the comments since and the push
  ([prompt](../.github/issue-agent-blocked-sweep.md)), and removes stale
  labels so the issue agent retries
- `.github/workflows/fix-pr-conflicts.yml` — after every push to `main`,
  finds open, non-draft pull requests from this repository whose
  branch conflicts with its base branch, and rebases and resolves the
  conflicts with the durable harness
  ([prompt](../.github/fix-pr-conflicts.md)). Each fixed branch is
  force-pushed with a lease on the checked-out commit, and the pull request
  is commented. A push to a pull request branch runs its checks and PR
  review, not this workflow again
- `.github/workflows/main-failure.yml` — when a package workflow fails on
  a push to `main`, runs the durable harness on `main` with the failed jobs
  and log tail; it fixes the cause, and the workflow pushes the fix to
  `fix/main-<workflow>` and opens a pull request labelled `main:fix`. While that
  pull request is open, later failures of the same workflow are skipped
- `.github/workflows/merge-pr.yml` — turns on auto-merge for every pull request
  into `main` when it is opened, reopened, marked ready for review or
  retargeted to `main`, so GitHub squash-merges it once all its required
  checks pass. Skips drafts and forks, and doesn't update a branch that is
  behind `main` (`rebase-next-pr.yml` does). Uses `ISSUE_AGENT_TOKEN`. To
  keep a pull request open, make it a draft or run
  `gh pr merge <number> --disable-auto`. GitHub can't auto-merge a pull
  request in a stack, so those are skipped with a notice: merge the stack
  with `gh stack merge <stack-number> --yes --squash`
- `.github/workflows/rebase-next-pr.yml` — after the last release of a push
  to `main`, every 30 minutes and on demand, rebases the next pull request
  that has auto-merge on and is behind `main`
  (`scripts/rebase-next-pr.mjs`). It rebases one at a time, because each
  rebase starts all checks and a review again: those that passed their
  required checks first, then the oldest. An up-to-date pull request holds
  the queue until it merges, a required check fails or an hour passes.
  Leaves out drafts, forks, stacked pull requests, conflicts and failed
  pull requests. Uses `ISSUE_AGENT_TOKEN`
- `.github/workflows/pr-review.yml` — once every other check of a pull
  request from this repository finished, the durable harness reviews it
  ([prompt](../.github/pr-review.md)) against its base branch (for a
  pull request in a stack, the branch below it, so only that layer): it
  rebases the branch onto the base when they conflict, never merging the
  base in, fixes failed checks, and checks that the pull request implements
  what it and the issues it closes ask for. The workflow pushes its changes
  to the branch (a rebase with `--force-with-lease` on the reviewed commit,
  and nothing when the branch has merge commits, conflict markers or an
  unfinished rebase), names the stacked pull requests that need a restack,
  and comments the review. Each head commit is reviewed once, and a pull
  request gets at most three review commits. When it doesn't push a new
  commit, it dispatches the Visual review workflow for the commit it
  reviewed, so visual changes are compared and approved only after review
- `.github/workflows/visual-review.yml` — dispatched after PR review; takes
  the reviewed commit's Playwright report from its UI app run, compares its
  screenshots with `main`'s, sets the **Visual review** status and comments
  the changes on the pull request. When screenshots changed, its **AI
  visual approval** job runs the durable harness
  ([prompt](../.github/visual-approval.md)) against the changed screenshots,
  the pull request and its diff, and turns the status green only for clearly
  intentional changes; otherwise its **Visual approval** job waits on the
  `harness-ui-visual-review` environment for a person and turns the status
  green. Merging into `main` requires that status, so a run that can't
  compare (no successful UI app run, an expired report or a crash) sets it to
  failure; fix the cause, then compare the head commit again with
  `gh workflow run visual-review.yml -f pr=<number>`
- `.github/workflows/ai-fix.yml` — the reusable workflow of the scheduled
  AI workflows below. It runs a prompt from `.github/` with the durable
  harness on `main`. It never opens issues: when the harness changes
  something, it pushes a branch and opens a labelled pull request. While
  that pull request is open, later runs of the same workflow are skipped.
  Like every pull request into `main`, it merges on its own once its
  required checks pass. A caller can add the output of a command to the
  prompt, and no output means there is nothing to do. To add a workflow,
  copy a caller and write its prompt. All can also start on demand
  - `security.yml` — daily, fixes security issues
    ([prompt](../.github/security.md)), except what a maintainer rejected
    in a closed `security` pull request
  - `ai-waste.yml` — daily, reads a digest of the effort AI agents wasted
    in the last day (failed pull request checks, review findings that
    asked for changes and the rework commits that followed, from
    `scripts/ai-waste-digest.mjs`) and changes the checks, skills and
    guidelines so the patterns stop ([prompt](../.github/ai-waste.md))
  - `upgrade-dependencies.yml` — daily, upgrades the npm packages, Bun,
    Node and GitHub Actions whose new version is more than a week old
    ([prompt](../.github/upgrade-dependencies.md))
  - `flaky-tests.yml` — daily, fixes the end-to-end test that most often
    passed only on a retry on `main` (`scripts/flaky-tests.mjs`,
    [prompt](../.github/flaky-tests.md))
  - `ci-speed.yml` — weekly, makes one measured improvement to the speed
    of CI ([prompt](../.github/ci-speed.md))
  - `testing-audit.yml` — weekly, moves end-to-end checks to unit tests
    where they fit, and fixes slow or fragile unit tests
    ([prompt](../.github/testing-audit.md))
- `.github/workflows/pi-config.yml` — lint and formatting for
  `packages/pi-config`
- `.github/workflows/dev-config.yml` — lint and formatting for
  `packages/dev-config`, plus workspace formatting and Markdown lint
- `.github/workflows/biome-plugin-css-units.yml` — formatting for
  `packages/biome-plugin-css-units`
- `.github/workflows/css-sustainability-check.yml` — reviews pull requests
  that change CSS against the [CSS guidelines](CSS_GUIDELINES.md). When it
  finds problems (`VERDICT: CHANGES NEEDED`), the same job runs the
  durable harness with the report
  ([prompt](../.github/css-sustainability-fix.md)) and pushes the fix to the
  pull request's branch, where the check runs again. A pull request gets at
  most three fix commits, so an unfixable finding doesn't loop, and PR review
  waits for it as for any other check
