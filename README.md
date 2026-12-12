# pi

The pi coding agent's durable harness, plus the shared development tooling
for this repository.

## Packages

| Package                                                  | Contents                                                         |
| -------------------------------------------------------- | ---------------------------------------------------------------- |
| [`packages/harness`](packages/harness)                   | `@chealt/harness`: a durable session store and harness for pi    |
| [`packages/harness-store`](packages/harness-store)       | `@chealt/harness-store`: `SessionStore`, SQLite and JSONL stores |
| [`packages/harness-core`](packages/harness-core)         | `@chealt/harness-core`: the runtime-agnostic durable harness     |
| [`packages/harness-cli`](packages/harness-cli)           | `@chealt/harness-cli`: the `chealt-harness` CLI and activity log |
| [`packages/harness-server`](packages/harness-server)     | `@chealt/harness-server`: the HTTP + SSE session API             |
| [`packages/harness-sync`](packages/harness-sync)         | `@chealt/harness-sync`: push and pull sessions to the cloud      |
| [`packages/harness-cloud`](packages/harness-cloud)       | `@chealt/harness-cloud`: the Cloudflare sync server              |
| [`packages/harness-store-do`](packages/harness-store-do) | `@chealt/harness-store-do`: the harness on Durable Objects       |
| [`packages/pi-ui-components`](packages/pi-ui-components) | `@chealt/pi-ui-components`: the UI's components and elements     |
| [`packages/harness-ui`](packages/harness-ui)             | `@chealt/harness-ui`: the harness UI, on Bun or as a Worker      |
| [`packages/issue-agent`](packages/issue-agent)           | `@chealt/issue-agent`: deliver an issue or split it              |
| [`packages/pi-config`](packages/pi-config)               | `@chealt/pi-config`: the pi extensions, prompts and settings     |
| `packages/dev-config`                                    | Shared oxlint, oxfmt, Biome and rumdl configuration              |
| `packages/biome-plugin-css-units`                        | Biome GritQL plugin used by the shared Biome configuration       |

The harness is documented in
[packages/harness/README.md](packages/harness/README.md). The issue
workflow is documented in
[packages/issue-agent/README.md](packages/issue-agent/README.md).

## Docs

- [Development](docs/DEVELOPMENT.md): setup, running pi through the
  harness, and how to write comments
- [Architecture and roadmap](docs/architecture.md): the local, GitHub
  Actions and Cloudflare runtimes, cloud sync, the UI, and the order of work
- [Testing guidelines](docs/TESTING_GUIDELINES.md)
- [CSS guidelines](docs/CSS_GUIDELINES.md)
- [CI](docs/CI.md): the workflows and what each one checks
- [Releasing](docs/RELEASING.md): npm releases and their one-time setup

## Quick start

```sh
bun install
bun run lint
bun run format:check
bun run test
```

## License

Licensed under the [GNU Affero General Public License v3.0 only](LICENSE).
