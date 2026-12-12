# @chealt/harness-cli

The `chealt-harness` CLI, the stdout/stderr activity log, and
`openDurableHarness` with Bun/Node defaults for the
[pi durable harness](../harness/README.md).

```js
import { createHarnessLogger, openDurableHarness } from "@chealt/harness-cli";
```

`openDurableHarness` here defaults `cwd` to `process.cwd()` and the store
to `<agentDir>/harness/harness.sqlite` (`databasePath`), or a JSONL
directory with `storeDirectory`, loads the
[config file](../harness/README.md#config) with `loadHarnessConfig`, then
calls the one in `@chealt/harness-core`. `createHarnessLogger` is documented in
[`@chealt/harness`](../harness/README.md#logging).

## CLI

```sh
bun run --cwd packages/harness-cli start "Explain the Worker's rate limiting"
bun run --cwd packages/harness-cli start --session 0198f3c2-... --resume
```

`chealt-harness --help` lists the options. `@chealt/harness` installs the
same bin.

## Testing

```sh
bun run test
```
