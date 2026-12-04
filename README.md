# pi

The pi coding agent's durable harness, plus the shared development tooling
for this repository.

## Packages

| Package                                    | Contents                                                      |
| ------------------------------------------ | ------------------------------------------------------------- |
| [`packages/harness`](packages/harness)     | `@chealt/harness`: a durable session store and harness for pi |
| [`packages/pi-config`](packages/pi-config) | `@chealt/pi-config`: the pi extensions, prompts and settings  |
| `packages/dev-config`                      | Shared oxlint, oxfmt, Biome and rumdl configuration           |
| `packages/biome-plugin-css-units`          | Biome GritQL plugin used by the shared Biome configuration    |

The harness is documented in
[packages/harness/README.md](packages/harness/README.md).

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

## CI

Each package has its own workflow:

- `.github/workflows/harness.yml` — lint, formatting and unit tests for
  `packages/harness`
- `.github/workflows/pi-config.yml` — lint and formatting for
  `packages/pi-config`
- `.github/workflows/dev-config.yml` — lint and formatting for
  `packages/dev-config`, plus workspace formatting and Markdown lint
- `.github/workflows/biome-plugin-css-units.yml` — formatting for
  `packages/biome-plugin-css-units`

## License

Licensed under the [GNU Affero General Public License v3.0 only](LICENSE).
