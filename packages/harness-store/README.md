# @chealt/harness-store

Durable session stores for the [pi durable harness](https://www.npmjs.com/package/@chealt/harness).

## Install

```sh
npm install @chealt/harness-store
```

## Use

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

## Session artifacts

A session's optional `artifacts` metadata is `{ commits, issues, prs }`.
Each of these is a list of strings, or objects identified by `url`. If the
field is missing, the session has no artifacts.

- `appendArtifacts(store, id, artifacts)` records only the artifacts the
  session doesn't have yet, as a custom `session_artifacts` entry, so every
  store keeps them. It returns all of the session's artifacts.
- `readArtifacts(store, id)` returns the recorded artifacts, or `undefined`
  when the session doesn't exist.
- `mergeArtifacts(...sets)` merges sets and drops duplicates.
- `sessionArtifacts(metadata)` reads the field from metadata, falling back
  to empty lists.

They're also exported from `@chealt/harness-store/interface`, for Workers.

## Contributing

See [DEVELOPMENT.md](https://github.com/chealt/pi/blob/main/packages/harness-store/DEVELOPMENT.md).
