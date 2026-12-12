# @chealt/harness-store

Durable session stores for the [pi durable harness](../harness/README.md).

```js
import { JsonlSessionStore, MemorySessionStore, SqliteSessionStore } from "@chealt/harness-store";
```

- `@chealt/harness-store/interface` — the `SessionStore` interface,
  `MemorySessionStore` and `assertSessionId`. It uses no file system or
  process APIs, so it runs on Bun, Node and Cloudflare Workers.
- `@chealt/harness-store/sqlite` — `SqliteSessionStore`, one SQLite
  database in WAL mode with `synchronous = FULL` (Bun, Node).
- `@chealt/harness-store/jsonl` — `JsonlSessionStore`, one fsynced JSONL
  file per session (Bun, Node).

A store is an object with:

- `read(id)` — the entries in append order, or `undefined`
- `write(id, entries)` — replace a session
- `append(id, entry)` — commit one entry before returning
- `list()` — the session ids
- `close()` — release resources

An implementation that returns from `append()` before the entry is durable
is not a durable store.

## Testing

```sh
bun run test
```
