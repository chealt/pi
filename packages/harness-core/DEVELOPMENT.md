# Developing @chealt/harness-core

Notes for working on this package in the monorepo. For using it, see
the [README](README.md).

The tests include a check that the core's sources import no
runtime-specific APIs (`node:*`, `bun:*` or `process`); keep it that way.

## Setup

Work from a clone of [chealt/pi](https://github.com/chealt/pi) and install
the workspace dependencies from the repository root:

```sh
bun install
```

## Checks

From `packages/harness-core`:

```sh
bun run test
bun run lint
bun run format:check
```

`bun run test` and `bun run lint` at the repository root run every package.

## Releasing

The package is released to npm on its own by semantic-release when a
conventional commit that touches `packages/harness-core` lands on `main`, or
when a workspace package it depends on is released.
