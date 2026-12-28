# @chealt/harness-server

An HTTP + server-sent events API for the
[pi durable harness](https://www.npmjs.com/package/@chealt/harness), so a UI can create, drive and
watch durable sessions.

The API is a runtime-agnostic `fetch(Request) => Response` handler: it uses
only `fetch` types and an injected `SessionStore`, so the same handler runs
under `Bun.serve` locally and in a Cloudflare Worker.

## Install

```sh
npm install @chealt/harness-server
```

## Run it locally

The `chealt-harness-server` command needs [Bun](https://bun.sh):

```sh
bunx chealt-harness-server --port 4317
```

It binds to `127.0.0.1` by default and keeps sessions in the same SQLite
database as `chealt-harness` (`<agentDir>/harness/harness.sqlite`), so
sessions survive a restart and the CLI and the server share them. Set
`CHEALT_HARNESS_TOKEN` to require `Authorization: Bearer <token>`. Run
`chealt-harness-server --help` for the other options.

From code:

```js
import { serveHarness } from "@chealt/harness-server/bun";

const { url, stop } = serveHarness({ port: 4317, token: "secret" });
```

## Use the handler

```js
import { createHarnessHandler } from "@chealt/harness-server";
import { MemorySessionStore } from "@chealt/harness-store/interface";

const handler = createHarnessHandler({
  store: new MemorySessionStore(),
  cwd: "/project",
});
const response = await handler.fetch(new Request("http://localhost/sessions"));
```

Options: `store` and `cwd` (required), `token`, `configDefaults` (the
[harness config](https://github.com/chealt/pi/blob/main/packages/harness/README.md#config) file's contents),
`harnessOptions` (more `openDurableHarness` options for every session, such
as `modelRuntime` or `agentDir`), `openHarness`, `allowOrigin` (CORS) and
`onError`. The handler also returns `idle(id)`, which waits for a session's
run, and `close()`, which closes event streams and harnesses but not the
store.

## API

All bodies are JSON.

| Route                        | Does                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `GET /sessions`              | Lists the sessions in the store                                                                |
| `POST /sessions`             | Creates a session from `{ id, cwd, model, thinking, tools, simplifiedEnglish }` (all optional) |
| `GET /sessions/:id`          | `{ id, cwd, config, running, needsResume, waitingForUser, entries }`                           |
| `PATCH /sessions/:id/config` | Changes `{ model, thinking, tools }` between turns; returns the config                         |
| `POST /sessions/:id/prompt`  | Starts a run with `{ text }`; returns `202`                                                    |
| `POST /sessions/:id/resume`  | Resumes an interrupted run; returns `202`                                                      |
| `POST /sessions/:id/abort`   | Aborts the current run                                                                         |
| `POST /sessions/:id/dismiss` | Dismisses the question it waits on; returns `{ id, waitingForUser }`                           |
| `GET /sessions/:id/events`   | Server-sent events for the session                                                             |
| `GET /sessions/events`       | Server-sent events for the session list                                                        |
| `GET /models`                | Chat models, with `available` when they have credentials                                       |
| `GET /tools`                 | Tools, with `default` for the ones active without a tools config                               |

`simplifiedEnglish` is read when the server opens the session. The server
does not record it in the session config or the session log, and
`PATCH /sessions/:id/config` refuses it.

A run that is already going answers `409`; invalid config answers `400`.
The id `events` is reserved for the session list stream. A session the server
has not opened yet is opened from the store on first use, so after a restart
`GET /sessions/:id` shows `needsResume` and
`POST /sessions/:id/resume` continues the interrupted run.

### Events

- `entry`: a committed session entry. Its event id is the entry's index in
  the session log. On connect, the stream replays the entries after
  `Last-Event-ID` (or `?lastEventId=`) from the store, so a reconnecting
  client misses nothing.
- `agent`: a live agent event (`message_update` deltas, `tool_execution_*`,
  `turn_end`, …). These have no id; the entries they produce do.
- `status`: `{ running }`.
- `config`: the config after a `PATCH`.
- `error`: `{ message }` when a run fails.

A `GET /sessions` item is `{ id, cwd, timestamp, prompt, open, running }`,
plus `metadata: { artifacts?, artifactEvents?, waitingForUser?, usage? }`
when the session recorded issues, pull requests or commits it produced
(`session_artifacts` and `session_artifact_events` entries), isn't running
and its last reply asks its user something (`waitsForUser`, so
`waitingForUser: true`), or its replies used tokens (`usage`, see
`usageFromEntries` in `@chealt/harness-store`), shaped like the synced
metadata harness-cloud lists, so the UI's dashboard reads both the same way.

### Session list events

`GET /sessions/events` sends a `session` event with a session's list item
(as `GET /sessions` returns it) when the session is created, gets new
entries, is opened, or starts or stops running. An item that hasn't changed
since the stream last sent it is skipped. Nothing is replayed on connect:
fetch `GET /sessions` once, then apply the events.

`EventSource` cannot send headers, so the token can also be passed as
`?token=`.

## Contributing

See [DEVELOPMENT.md](https://github.com/chealt/pi/blob/main/packages/harness-server/DEVELOPMENT.md).
