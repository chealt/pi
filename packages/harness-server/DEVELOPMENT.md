# Developing @chealt/harness-server

Notes for working on this package in the monorepo. For using it, see
the [README](README.md).

## Run the server from the repository

```sh
bun run --cwd packages/harness-server start --port 4317
```

`start` points the server at the repository root.

## Setup

Work from a clone of [chealt/pi](https://github.com/chealt/pi) and install
the workspace dependencies from the repository root:

```sh
bun install
```

## Checks

From `packages/harness-server`:

```sh
bun run test
bun run lint
bun run format:check
```

`bun run test` and `bun run lint` at the repository root run every package.

## Releasing

The package is released to npm on its own by semantic-release when a
conventional commit that touches `packages/harness-server` lands on `main`, or
when a workspace package it depends on is released.
