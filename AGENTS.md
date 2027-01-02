# Agent instructions

## Commits and pull requests

Do not add a `Co-authored-by` trailer to a commit message or a pull
request description. Authorship stays with the person or automation that
made the change.

## Creating issues

Every new issue starts an Issue agent run (`.github/workflows/issue-agent.yml`)
unless it has the `artisan` label. When you create an issue that you or the
user will work on locally, create it with the label so that no agent picks it
up as well (`gh issue create --label artisan ...`). The workflow checks the
labels when the issue is opened, so adding the label afterwards does not stop
a run that has already started.

## Updating branches

Bring a branch up to date with `main` or resolve pull request conflicts by
rebasing (`git rebase origin/main`, then `git push --force-with-lease`).
Never merge `main` into a branch.

## Dependent pull requests

When a change needs another pull request that isn't merged yet, put them in
a GitHub stack instead of hand-chaining branches: `gh stack add <branch>` on
top of the one it needs and `gh stack submit --auto`, or `gh stack link
<pr>...` (bottom to top) for pull requests that already exist. Follow the
`gh-stack` skill: always use its non-interactive forms. When a pull request
below merges, GitHub rebases the rest; bring your local branches along with
`gh stack sync`, and resolve conflicts by rebasing, as above. Don't stack
what doesn't depend on unmerged work: branch it from `main`.

## Before pushing

Run `bun run format` and `bun run lint` (the pre-commit hook rejects
unformatted staged files), and run the tests of the packages you changed.
When CSS changes, also run
`packages/pi-config/skills/css-sustainability/scripts/check.sh` before
pushing: it runs the pull request's CSS check locally and prints the report,
so findings cost a fix push instead of a review round. For changes to
`harness-ui` or `harness-ui-components` styles, colors or UI, also run
`bun run --cwd packages/harness-ui test:e2e`: its axe check catches WCAG
contrast failures in light and dark themes, and its `@ui` screenshots show
the change.

Read the guidance that covers what you touch before writing it:
`docs/CSS_GUIDELINES.md` and the `css-sustainability` skill for CSS,
`docs/TESTING_GUIDELINES.md` for tests, and the `package-exports` skill for
package exports. Keep the pull request description in step with the branch
when a push changes behaviour, defaults, examples or a model chain.

## Delivering an issue

Implement every requirement the issue asks for, including live updates,
documentation and an end-to-end test or `@ui` screenshot for new UI. Before
opening the pull request, re-read the issue and check off each requirement;
don't leave one for review to catch.

Update the docs the change makes stale in the same change: the owning
package's README for changed behaviour, routes, configuration, environment
variables, exported API or backfill version, plus the architecture guide,
the site docs, CLI help text, tool descriptions or code comments that
describe it. Remove claims the change makes false. Read and follow
`packages/pi-config/skills/documentation-sweep/SKILL.md` to find every stale
claim before you push.

Make sure the new behaviour is reachable through the real entry points with
real data: don't build against a field no current code produces, or depend
on an unmerged or closed pull request. If the issue depends on that, split
or block it instead.
