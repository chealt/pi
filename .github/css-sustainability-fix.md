# Fix the CSS Sustainability Check

You are fixing a pull request whose CSS sustainability check failed. Its
report is below: it lists problems in the CSS the pull request adds or
changes and what to change in each rule. Read `docs/CSS_GUIDELINES.md` in
full and `packages/pi-config/skills/css-sustainability/SKILL.md` first, and
skim `packages/harness-ui-components/src/components/global.css` for the
tokens, base rules and utilities that already exist.

Fix every problem the report says the pull request introduces; the
follow-up items don't fail the check, so fix only the small, clear ones.
For each finding, read the relevant components and markup and make the
smallest change that follows the guidelines. Look for the same problem
elsewhere in the pull request's diff, and remove CSS or markup classes the
fix makes dead. Don't change unrelated code or restyle the page.

Run `bun run lint` in each package whose CSS changed (Biome catches hex
colors, `px` and duplicate properties) and `bun run format` so the
pre-commit hook accepts the commit. You don't need to run the CSS
sustainability check again: the workflow pushes your changes and the check
reruns. Don't commit or push: leave your changes in the working tree, and
the workflow commits and pushes them.

End your reply with a short Markdown summary for the pull request: what
you fixed, and any finding you could not fix.
