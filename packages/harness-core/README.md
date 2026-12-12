# @chealt/harness-core

The runtime-agnostic core of the [pi durable harness](../harness/README.md):
`DurableSessionManager`, `repairInterruptedToolCalls` and
`openDurableHarness`.

The core's own code uses no `node:*`, `bun:*` or `process` APIs. The file
system, the working directory and the store are injected, so the same code
can run on Bun, Node and Cloudflare Workers:

```js
import { openDurableHarness } from "@chealt/harness-core";
import { MemorySessionStore } from "@chealt/harness-store/interface";

const harness = await openDurableHarness({
  cwd: "/project",
  store: new MemorySessionStore(),
});
```

`cwd` and `store` are required; every other option is as documented in
[`@chealt/harness`](../harness/README.md#options), except `databasePath`
and `storeDirectory`, which belong to `@chealt/harness-cli`. For the Bun and
Node defaults, use `@chealt/harness-cli` or `@chealt/harness`.

Subpaths: `@chealt/harness-core/manager` (`DurableSessionManager`) and
`@chealt/harness-core/repair`.

## Testing

```sh
bun run test
```

The tests include a check that the core's sources import no runtime-specific
APIs.
