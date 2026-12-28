# Upgrade dependencies

Upgrade the outdated dependencies of this Bun monorepo.

## What to upgrade

- The npm packages of every workspace (`bun outdated -r`) and the
  `overrides` in the root `package.json`. Remove an override that is no
  longer necessary.
- Bun (`packageManager` and `engines` in the root `package.json`) and Node
  (`engines`).
- The GitHub Actions in `.github/workflows`. Third-party actions are pinned
  to a commit, with the version in a comment: update both. Take the commit
  from the action's own repository.

## Rules

- Only take a version that was published more than seven days ago
  (`npm view <package> time --json`, or the date of the GitHub release).
  A vulnerability that `bun audit` reports is the one exception.
- Read the changelog of a major version, and make the changes it needs. If
  they are large, leave the upgrade out and say so.
- Read the comments near a pinned version: some pins have a reason.
- Update `bun.lock` with `bun install`, not by hand.
- Run `bun run lint`, `bun run format:check` and `bun run test`. If an
  upgrade breaks them and the fix is not small, leave that upgrade out.
- If nothing is outdated, change nothing.

Do not commit or push: leave the changes in the working tree. End your reply
with the pull request description, in Markdown: each dependency with its
old and new version, the changes a major version needed, and the upgrades you
left out and why.
