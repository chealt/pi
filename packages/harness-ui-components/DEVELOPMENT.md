# Developing @chealt/harness-ui-components

Notes for working on this package in the monorepo. For using it, see
the [README](README.md).

The tests run with Vitest. The CSS follows the
[CSS guidelines](https://github.com/chealt/pi/blob/main/docs/CSS_GUIDELINES.md).

## Setup

Work from a clone of [chealt/pi](https://github.com/chealt/pi) and install
the workspace dependencies from the repository root:

```sh
bun install
```

## Checks

From `packages/harness-ui-components`:

```sh
bun run test
bun run lint
bun run format:check
```

`bun run test` and `bun run lint` at the repository root run every package.

## Releasing

The package is released to npm on its own by semantic-release when a
conventional commit that touches `packages/harness-ui-components` lands on `main`.
