# pi

The pi coding agent's durable harness, plus the shared development tooling
for this repository.

## Packages

| Package                                        | Contents                                                      |
| ---------------------------------------------- | ------------------------------------------------------------- |
| [`packages/harness`](packages/harness)         | `@chealt/harness`: a durable session store and harness for pi |
| [`packages/issue-agent`](packages/issue-agent) | `@chealt/issue-agent`: deliver an issue or split it           |
| [`packages/pi-config`](packages/pi-config)     | `@chealt/pi-config`: the pi extensions, prompts and settings  |
| `packages/dev-config`                          | Shared oxlint, oxfmt, Biome and rumdl configuration           |
| `packages/biome-plugin-css-units`              | Biome GritQL plugin used by the shared Biome configuration    |

The harness is documented in
[packages/harness/README.md](packages/harness/README.md). The issue
workflow is documented in
[packages/issue-agent/README.md](packages/issue-agent/README.md).

## Development

This repository uses [Bun](https://bun.sh) workspaces.

```sh
bun install
bun run lint
bun run format:check
bun run test
```

Run the harness:

```sh
bun run start "Explain the Worker's rate limiting"
```

Run the issue agent on one issue:

```sh
GITHUB_REPOSITORY=chealt/pi ISSUE_NUMBER=42 bun run issue-agent
```

### Comments

Comment only what the code cannot say: a workaround, a GitHub quirk, the
reason the obvious implementation is wrong. Say _why_, never _what_ the
next line does — that belongs in a name, a test, or this README. Past a
couple of lines it is documentation, so move it into the package README
and leave a pointer at most. This applies to everyone, including the
issue agent: the workarounds it discovers are worth a README paragraph,
not a paragraph above the line that needs them.

## CI

Each package has its own workflow:

- `.github/workflows/harness.yml` — lint, formatting and unit tests for
  `packages/harness`
- `.github/workflows/issue-agent-ci.yml` — lint, formatting and unit tests
  for `packages/issue-agent`
- `.github/workflows/issue-agent.yml` — the issue workflow itself, which
  runs on `issues.opened`, and on `issues.unlabeled` when `agent:blocked`
  is removed
- `.github/workflows/pi-config.yml` — lint and formatting for
  `packages/pi-config`
- `.github/workflows/dev-config.yml` — lint and formatting for
  `packages/dev-config`, plus workspace formatting and Markdown lint
- `.github/workflows/biome-plugin-css-units.yml` — formatting for
  `packages/biome-plugin-css-units`

## License

Licensed under the [GNU Affero General Public License v3.0 only](LICENSE).
