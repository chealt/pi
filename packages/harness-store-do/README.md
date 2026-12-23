# @chealt/harness-store-do

Runs the pi durable harness on Cloudflare: a `SessionStore` on Durable
Object SQLite storage, a Durable Object per session that runs the agent loop
and resumes it after an eviction, and a Worker that serves the
[`harness-server`](../harness-server) session API in front of them.

## Pieces

- `DurableObjectSessionStore(ctx.storage)` (`@chealt/harness-store-do/store`):
  the `SessionStore` interface on `ctx.storage.sql`, one row per entry.
  SQLite writes in a Durable Object are synchronous calls, and the output
  gate holds back every response and outgoing request (the next model call,
  a sync push) until the writes before it are durable. So an entry is
  committed before the agent acts on it.
- `HarnessObject`: the Durable Object. It serves `createHarnessHandler` on
  the store. Starting a run (`POST /sessions/:id/prompt` or `/resume`)
  records the run and sets an alarm. The alarm handler waits for the run,
  which keeps the object alive. If the object is evicted mid-run, the alarm
  fires again in a new instance, or the next request sets it. That instance
  opens the session, which repairs interrupted tool calls with
  `repairInterruptedToolCalls`, and resumes it. After `maxResumeAttempts`
  (3) resumes the run is given up and stays resumable by hand.
- `createHarnessWorker()`: the Worker. It checks `Authorization: Bearer
  <HARNESS_TOKEN>` and sends `/sessions/:id/*` to the session's object.
  `POST /sessions` picks the session id (or takes `id` from the body) and
  creates the session in a new object. `GET /models` and `GET /tools` go to
  a shared object. `GET /sessions` answers `405`, because objects do not
  know about each other: list sessions on harness-cloud. `GET /runner` and
  `POST /runner/jobs` serve harness-cloud (see Run as a runner).

Sessions sync to [harness-cloud](../harness-cloud) in the background, through
the `HARNESS_CLOUD` service binding with a harness-cloud API token in
`HARNESS_SYNC_TOKEN` (create one with `chealt-harness login`). They are
tagged with the `cloudflare` origin. Without both, sessions do not sync.

## Run as a runner

A deployed Worker can continue sessions for anyone who registers it in
their harness-cloud workspace by its URL and token (harness-cloud README:
Runners and jobs). To set one up:

1. Deploy the Worker (below), with its `HARNESS_TOKEN` and the model
   provider's API key, and the `HARNESS_CLOUD` service binding to
   harness-cloud. Use your own deploy of this package, outside this
   repository: the Worker runs with your provider keys and bills your
   Cloudflare account.
2. Register it: `chealt-harness runner add cloudflare --url
   https://<worker>.workers.dev`, or `/runner add cloudflare` in the TUI,
   or `POST /v1/runners` `{ kind: "cloudflare", label, config: { url },
   secret: <HARNESS_TOKEN> }`. harness-cloud checks the URL and token with
   `GET /runner`, stores the token encrypted, and answers a runner API
   token once.
3. `wrangler secret put HARNESS_RUNNER_TOKEN` with that token.
   `GET /runner` then answers `ready: true`.

Continuing a session on the runner makes harness-cloud call
`POST /runner/jobs` `{ jobId, sessionId }`. The Worker hands the job to the
session's object, which records it and starts it from its alarm: it claims
the job with `HARNESS_RUNNER_TOKEN` (leasing the session to it), pulls the
session from harness-cloud, resumes it and sends the job's prompt while
renewing the lease, pushes it and finishes the job, as failed when the run
throws. Each step is recorded, so an eviction picks the job up where it
stopped. With `HARNESS_RUNNER_TOKEN` set, sessions sync with that token
instead of `HARNESS_SYNC_TOKEN`, since only the lease holder may write a
leased session.

Remove the runner (`chealt-harness runner remove <id>`) to revoke its
token; rotate `HARNESS_TOKEN` and register the Worker again to change the
other one.

## Configure

`src/main.js` is the deployable Worker. It reads the model from
`HARNESS_MODEL` and the allowed tools from `HARNESS_TOOLS`. To configure
more, export your own subclass:

```js
import { HarnessObject, createHarnessWorker } from "@chealt/harness-store-do";

export class Harness extends HarnessObject {
  constructor(ctx, env) {
    super(ctx, env, async (env) => ({
      configDefaults: {
        model: "anthropic/claude-sonnet-4-5",
        tools: { allow: ["fetch_page"] },
      },
      harnessOptions: { customTools: [fetchPageTool] },
    }));
  }
}

export default createHarnessWorker();
```

The options are `cwd`, `configDefaults`, `harnessOptions` (any
`openDurableHarness` option), `sync`, `runner`, `retryMs`, `maxResumeAttempts` and
`onError`. They are documented in `src/harness-object.js`.

## Deploy

Deploys are automated in #22. By hand:

```sh
wrangler secret put HARNESS_TOKEN
wrangler secret put HARNESS_SYNC_TOKEN   # optional
wrangler secret put HARNESS_RUNNER_TOKEN # optional: as a registered runner
wrangler secret put ANTHROPIC_API_KEY    # or another provider's key
wrangler deploy
```

[`wrangler.jsonc`](wrangler.jsonc) needs:

- `nodejs_compat`. pi uses Node's APIs, and the flag exposes vars and
  secrets as `process.env`, where pi looks for API keys.
- `define` for `import.meta.url`. pi reads it when it loads, and a bundled
  Worker has none.
- A SQLite-backed Durable Object class (`new_sqlite_classes`).

## Limits

pi runs in workerd with `nodejs_compat` as is: sessions, the agent loop,
model calls, compaction and custom tools work. The tests run the bundled
Worker in workerd. The built-in tools are another matter:

- `bash` (and `powershell`) need `child_process`, which Workers do not
  have.
- `read`, `write`, `edit`, `ls`, `find` and `grep` run against the Workers
  virtual file system, which is empty apart from a `/tmp` that does not
  outlive a request. They do nothing useful.

So the deployable Worker allows no tools unless `HARNESS_TOOLS` names some.
Give a session tools that fit Workers: HTTP calls, or tools that run file
and shell commands in a Cloudflare Sandbox or Container bound to the session,
passed as `customTools` or extensions. Tool selection per session works as
everywhere else (`tools.allow` and `tools.deny`, #17).

Other limits:

- The bundle is about 15 MB, 2.7 MB gzipped. That is close to the free
  plan's 3 MB compressed limit; the paid plan allows 10 MB.
- A run is kept alive by its alarm handler, which Cloudflare stops after
  15 minutes of wall time. A longer run is cut off like an eviction and
  resumed from its last committed entry.
- A tool call that an eviction interrupts gets an error result saying its
  outcome is unknown. Its side effects may have happened.
- Extensions, skills and `AGENTS.md` are not loaded from a file system.
  Pass them as factories in `harnessOptions`.

## Develop

```sh
bun run test
```

The tests run the store and `HarnessObject` under Bun on harness-cloud's
SQLite fake of `ctx.storage.sql`, with a faux model. They also bundle a test
Worker with wrangler, the way a deploy does, and run it in workerd with
Miniflare. That test restarts Miniflare mid-tool-call to evict the object,
and checks that the new instance repairs and resumes the run.
