# @chealt/harness-core

The runtime-agnostic core of the [pi durable harness](https://www.npmjs.com/package/@chealt/harness):
`DurableSessionManager`, `repairInterruptedToolCalls` and
`openDurableHarness`.

## Install

```sh
npm install @chealt/harness-core @chealt/harness-store
```

## Use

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
[`@chealt/harness`](https://github.com/chealt/pi/blob/main/packages/harness/README.md#options), except `databasePath`
and `storeDirectory`, which belong to `@chealt/harness-cli`. For the Bun and
Node defaults, use `@chealt/harness-cli` or `@chealt/harness`. The core
does not read config files: pass the file's contents as `configDefaults`
(see [Config](https://github.com/chealt/pi/blob/main/packages/harness/README.md#config)).

Subpaths: `@chealt/harness-core/manager` (`DurableSessionManager`),
`@chealt/harness-core/config` (config merging, validation and tool
filtering) and `@chealt/harness-core/repair`.

## Contributing

See [DEVELOPMENT.md](https://github.com/chealt/pi/blob/main/packages/harness-core/DEVELOPMENT.md).
