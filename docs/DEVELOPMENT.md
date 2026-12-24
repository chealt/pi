# Development

This repository uses [Bun](https://bun.sh) workspaces.

```sh
bun install
bun run lint
bun run format:check
bun run test
```

`bun install` also points git at `.githooks/`. Its pre-commit hook rejects
staged files that are not formatted or staged Markdown that fails the
Markdown lint; fix it with `bun run format` (`bun run format:md` for
Markdown only).

Before pushing, run `bun run lint` and `bun run format:check`, plus the tests
of the packages you changed. When CSS changes, run
`packages/pi-config/skills/css-sustainability/scripts/check.sh`; it runs the
pull request's CSS check locally. Changes to `harness-ui` or
`harness-ui-components` styles, colors or UI also need
`bun run --cwd packages/harness-ui test:e2e`: axe checks WCAG contrast in
both themes, and the `@ui` screenshots show the new UI.

Tests follow the [testing guidelines](TESTING_GUIDELINES.md), and CSS
follows the [CSS guidelines](CSS_GUIDELINES.md).

## Running pi

Everything in this repository that runs pi, locally and in CI, goes
through the durable harness (`chealt-harness`), not the `pi` CLI, so every
run is stored durably and pushed to the cloud sync server.
`bun run lint:harness` fails on a direct `pi` call in a workflow or script.

Set it up once per machine:

```sh
bun link --cwd packages/harness-cli   # puts chealt-harness on the PATH
export CHEALT_SYNC_URL=https://sync.example.com
bun packages/harness-sync/src/cli.js login
```

Then use `chealt-harness` where you would use `pi`:

```sh
chealt-harness                                     # interactive
chealt-harness "Explain the Worker's rate limiting"
bun run start "Explain the Worker's rate limiting" # without bun link
```

Run the issue agent on one issue:

```sh
GITHUB_REPOSITORY=chealt/pi ISSUE_NUMBER=42 bun run issue-agent
```

## Comments

Comment only what the code cannot say: a workaround, a GitHub quirk, the
reason the obvious implementation is wrong. Say _why_, never _what_ the
next line does — that belongs in a name, a test, or the docs. Past a
couple of lines it is documentation, so move it into the package README
and leave a pointer at most. This applies to everyone, including the
issue agent: the workarounds it discovers are worth a README paragraph,
not a paragraph above the line that needs them.
