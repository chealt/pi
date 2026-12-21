# Developing @chealt/harness

Notes for working on this package in the monorepo. For using it, see
the [README](README.md).

## Run the CLI from the repository

```sh
bun run --cwd packages/harness start "Explain the Worker's rate limiting"
bun run --cwd packages/harness-cli start --session 0198f3c2-... --resume
```

The `start` script points the harness at the repository root. Pass
`--cwd <dir>` to run it on another project.

The tests use pi's faux provider, so they need no credentials and no
network.

## Setup

Work from a clone of [chealt/pi](https://github.com/chealt/pi) and install
the workspace dependencies from the repository root:

```sh
bun install
```

## Checks

From `packages/harness`:

```sh
bun run test
bun run lint
bun run format:check
```

`bun run test` and `bun run lint` at the repository root run every package.

## Releasing

The package is released to npm on its own by semantic-release when a
conventional commit that touches `packages/harness` lands on `main`, or when a
workspace package it depends on is released.
