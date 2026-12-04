# pi

The pi coding agent's durable harness, plus the shared development tooling
for this repository.

## Packages

| Package                                | Contents                                                      |
| -------------------------------------- | ------------------------------------------------------------- |
| [`packages/harness`](packages/harness) | `@chealt/harness`: a durable session store and harness for pi |
| `packages/dev-config`                  | Shared oxlint, oxfmt, Biome and rumdl configuration           |
| `packages/biome-plugin-css-units`      | Biome GritQL plugin used by the shared Biome configuration    |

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

`.github/workflows/ci.yml` runs lint, formatting checks and the harness's
unit tests on every push and pull request.

## License

MIT
