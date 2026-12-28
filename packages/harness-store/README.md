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

## Waiting for the user

`waitsForUser(entries)` tells whether a session's log ends with a final
assistant reply (`stopReason: "stop"`) whose text ends with a question, so
the UI and synced metadata can flag sessions waiting for their user's answer.
It is a heuristic: the harness has no dedicated "ask the user" tool. Closing
markdown or quotes after the `?` still count. A custom entry after the
question ends the wait: `NEXT_SESSION_ENTRY` (`harness-next-session`, another
session replaced this one) or `QUESTION_DISMISSED_ENTRY`
(`harness-question-dismissed`, the user dismissed the question). A later
question makes the session wait again. All three are exported from
`@chealt/harness-store` and `@chealt/harness-store/interface`.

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

### Artifact events

What a session did to its artifacts, and when: one event per action
(`{ kind, action, ref, toolCallId, timestamp?, url?, repo?, host?, branch? }`,
e.g. a PR `created`, a branch `force-pushed`), tied to the tool call that
did it, so a session log can show it next to that call. `host` names the
repository's host when it isn't GitHub (e.g. `bitbucket.org`).

- `appendArtifactEvents(store, id, events)` records the events the session
  doesn't have yet (one action on one artifact by one tool call) as a
  custom `session_artifact_events` entry, and returns them.
- `artifactEventsFromEntries(entries)` returns the recorded events in order.
- `newArtifactEvents(entries, events)` filters `events` to the unrecorded ones.

They're also exported from `@chealt/harness-store/interface`, for Workers.

## Session usage

`usageFromEntries(entries)` sums the `usage` pi records on every assistant
message: `{ input, output, cacheRead, cacheWrite, cost }`, with `cost` the
sum of `usage.cost.total` (USD). It's undefined when no message has any.
harness-sync puts it in the synced metadata and harness-server in its
session list as `usage`.

## Contributing

See [DEVELOPMENT.md](https://github.com/chealt/pi/blob/main/packages/harness-store/DEVELOPMENT.md).
