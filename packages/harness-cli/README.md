# @chealt/harness-cli

The `chealt-harness` CLI, the stdout/stderr activity log, and
`openDurableHarness` with Bun/Node defaults for the
[pi durable harness](https://www.npmjs.com/package/@chealt/harness).

## Install

```sh
npm install @chealt/harness-cli
```

## Use

```js
import { createHarnessLogger, openDurableHarness } from "@chealt/harness-cli";
```

`openDurableHarness` here defaults `cwd` to `process.cwd()` and the store
to `<agentDir>/harness/harness.sqlite` (`databasePath`), or a JSONL
directory with `storeDirectory`, loads the
[config file](https://github.com/chealt/pi/blob/main/packages/harness/README.md#config) with `loadHarnessConfig`, then
calls the one in `@chealt/harness-core`. `createHarnessLogger` is documented in
[`@chealt/harness`](https://github.com/chealt/pi/blob/main/packages/harness/README.md#logging).

## CLI

```sh
npx chealt-harness "Explain the Worker's rate limiting"
npx chealt-harness --session 0198f3c2-... --resume
```

`chealt-harness --help` lists the options. `@chealt/harness` installs the
same bin. `--output <file>` writes the last assistant reply to a file, for
scripts that need the answer without the activity log.

## Sync

When a sync server is configured (`CHEALT_SYNC_URL`, or
`chealt-harness-sync login`; on GitHub Actions the workflow's OIDC token
with `permissions: id-token: write`), `openDurableHarness` pushes the
session to it after every prompt and resume and before closing, so every
run, local or CI, has a snapshot in the cloud. Sync failures are logged and
never fail the run. Pass `sync: false` (`--no-sync`, or `CHEALT_SYNC=off`)
to turn it off, or a client from `createSyncClient` to use that one. See
[`@chealt/harness-sync`](https://github.com/chealt/pi/blob/main/packages/harness-sync/README.md#automatic-sync).

## Contributing

See [DEVELOPMENT.md](https://github.com/chealt/pi/blob/main/packages/harness-cli/DEVELOPMENT.md).
