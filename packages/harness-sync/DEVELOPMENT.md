# Developing @chealt/harness-sync

Notes for working on this package in the monorepo. For using it, see
the [README](README.md).

`createMemorySyncServer()` is the fake server in the tests. The real server
is [`packages/harness-cloud`](https://github.com/chealt/pi/tree/main/packages/harness-cloud).

## Setup

Work from a clone of [chealt/pi](https://github.com/chealt/pi) and install
the workspace dependencies from the repository root:

```sh
bun install
```

## Checks

From `packages/harness-sync`:

```sh
bun run test
bun run lint
bun run format:check
```

`bun run test` and `bun run lint` at the repository root run every package.

## Releasing

The package is released to npm on its own by semantic-release when a
conventional commit that touches `packages/harness-sync` lands on `main`, or
when a workspace package it depends on is released.
