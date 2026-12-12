import { createHarnessHandler, ObservableSessionStore } from "@chealt/harness-server";
import { createSyncClient, detectOrigin, startContinuousSync } from "@chealt/harness-sync";
import { DurableObjectSessionStore } from "./store.js";

const DEFAULT_CWD = "/workspace";
const DEFAULT_AGENT_DIR = "/tmp/pi-agent";
const DEFAULT_RETRY_MS = 30_000;
const DEFAULT_MAX_RESUME_ATTEMPTS = 3;
const DEFAULT_SYNC_URL = "https://harness-cloud";

const RUN_SCHEMA =
  "CREATE TABLE IF NOT EXISTS harness_runs (session_id TEXT PRIMARY KEY, attempts INTEGER NOT NULL)";

const RUN_ROUTE = /^\/sessions\/([^/]+)\/(prompt|resume)$/;

/** The continuous sync to harness-cloud, when the Worker has a binding for it. */
const defaultSync = (env, sync) => {
  if (sync === false) {
    return undefined;
  }
  if (sync?.client !== undefined) {
    return sync.client;
  }
  const binding = sync?.binding ?? env.HARNESS_CLOUD;
  const token = sync?.token ?? env.HARNESS_SYNC_TOKEN;
  if (binding === undefined || !token) {
    return undefined;
  }
  return createSyncClient({
    url: sync?.url ?? DEFAULT_SYNC_URL,
    token,
    origin: detectOrigin(env, { runtime: "cloudflare", host: sync?.host }),
    fetch: (input, init) => binding.fetch(input, init),
  });
};

/**
 * A Durable Object that runs pi durable harness sessions on its SQLite
 * storage. The Worker gives each session its own object (see
 * `createHarnessWorker`), and the object serves the `harness-server` session
 * API for it.
 *
 * A run outlives the request that started it: starting one (a prompt or a
 * resume) records it and sets an alarm, and the alarm handler waits for the
 * run, which keeps the object alive. When the object is evicted mid-run, the
 * alarm fires again in a new instance (or the next request sets it), which
 * opens the session (repairing interrupted tool calls) and resumes it. After
 * `maxResumeAttempts` failed resumes the run is given up and stays
 * resumable by `POST /sessions/<id>/resume`.
 *
 * Subclass it to configure the harness, and export the subclass from the
 * Worker:
 *
 * ```js
 * export class Harness extends HarnessObject {
 *   constructor(ctx, env) {
 *     super(ctx, env, (env) => ({ configDefaults: { model: env.MODEL } }));
 *   }
 * }
 * ```
 *
 * Options (an object, or a function of `env` returning one or a promise):
 * - `cwd`: the working directory of new sessions (default `/workspace`).
 * - `configDefaults`: the harness config (`{ model, thinking, tools }`).
 * - `harnessOptions`: more `openDurableHarness` options (`modelRuntime`,
 *   `customTools`, `extensionFactories`, …). `agentDir` defaults to
 *   `/tmp/pi-agent`.
 * - `sync`: `false`, `{ client }` or `{ binding, token, url, host }`. By
 *   default sessions sync to harness-cloud through the `HARNESS_CLOUD`
 *   service binding with the `HARNESS_SYNC_TOKEN` secret, when both are set.
 * - `retryMs`, `maxResumeAttempts`: how resumes after an eviction retry.
 * - `onError(error)`: background failures (runs, sync).
 */
class HarnessObject {
  #ctx;
  #env;
  #options;
  #store;
  #ready;
  #handler;
  #sync;
  #retryMs = DEFAULT_RETRY_MS;
  #maxResumeAttempts = DEFAULT_MAX_RESUME_ATTEMPTS;
  #onError = (error) => console.error(error);

  constructor(ctx, env, options = {}) {
    this.#ctx = ctx;
    this.#env = env;
    this.#options = options;
    this.#store = new ObservableSessionStore(new DurableObjectSessionStore(ctx.storage));
    ctx.storage.sql.exec(RUN_SCHEMA);
    // A run that an eviction cut short resumes from the alarm. The alarm
    // survives an eviction; this covers an object that lost it.
    ctx.blockConcurrencyWhile?.(async () => {
      if (this.#pendingRuns().length > 0 && (await ctx.storage.getAlarm()) === null) {
        await ctx.storage.setAlarm(Date.now());
      }
    });
  }

  /** The session store, for tests and subclasses. */
  get store() {
    return this.#store;
  }

  #ensureReady() {
    this.#ready ??= (async () => {
      const options =
        (typeof this.#options === "function" ? await this.#options(this.#env) : this.#options) ??
        {};
      this.#retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
      this.#maxResumeAttempts = options.maxResumeAttempts ?? DEFAULT_MAX_RESUME_ATTEMPTS;
      this.#onError = options.onError ?? this.#onError;
      this.#handler = createHarnessHandler({
        store: this.#store,
        cwd: options.cwd ?? DEFAULT_CWD,
        configDefaults: options.configDefaults,
        harnessOptions: { agentDir: DEFAULT_AGENT_DIR, ...options.harnessOptions },
        onError: (error) => this.#onError(error),
      });
      const client = defaultSync(this.#env, options.sync);
      if (client !== undefined) {
        this.#sync = startContinuousSync({
          client,
          store: this.#store,
          onError: (error) => this.#onError(error),
        });
      }
      return this.#handler;
    })().catch((error) => {
      this.#ready = undefined;
      throw error;
    });
    return this.#ready;
  }

  #pendingRuns() {
    return this.#ctx.storage.sql.exec("SELECT session_id, attempts FROM harness_runs").toArray();
  }

  async #startRun(id) {
    this.#ctx.storage.sql.exec(
      "INSERT INTO harness_runs (session_id, attempts) VALUES (?, 0) ON CONFLICT (session_id) DO UPDATE SET attempts = 0",
      id
    );
    await this.#ctx.storage.setAlarm(Date.now());
  }

  async #call(method, path) {
    const response = await this.#handler.fetch(
      new Request(`https://harness${path}`, {
        method,
        headers: { "content-type": "application/json" },
      })
    );
    return { status: response.status, body: await response.json().catch(() => undefined) };
  }

  async fetch(request) {
    const handler = await this.#ensureReady();
    const response = await handler.fetch(request);
    const run = RUN_ROUTE.exec(new URL(request.url).pathname);
    if (request.method === "POST" && run !== null && response.status === 202) {
      await this.#startRun(decodeURIComponent(run[1]));
    }
    return response;
  }

  /**
   * Wait for every recorded run; resume the ones an eviction interrupted.
   */
  async alarm() {
    const handler = await this.#ensureReady();
    let retry = false;
    for (const { session_id: id, attempts } of this.#pendingRuns()) {
      await handler.idle(id);
      let session = await this.#call("GET", `/sessions/${encodeURIComponent(id)}`);
      if (session.status === 200 && session.body.needsResume) {
        if (attempts >= this.#maxResumeAttempts) {
          this.#onError(new Error(`Gave up resuming session ${id} after ${attempts} attempts`));
        } else {
          this.#ctx.storage.sql.exec(
            "UPDATE harness_runs SET attempts = attempts + 1 WHERE session_id = ?",
            id
          );
          await this.#call("POST", `/sessions/${encodeURIComponent(id)}/resume`);
          await handler.idle(id);
          session = await this.#call("GET", `/sessions/${encodeURIComponent(id)}`);
        }
      }
      const unfinished =
        session.status === 200 &&
        session.body.needsResume &&
        attempts + 1 < this.#maxResumeAttempts;
      if (unfinished) {
        retry = true;
      } else {
        this.#ctx.storage.sql.exec("DELETE FROM harness_runs WHERE session_id = ?", id);
      }
    }
    await this.#sync?.flush();
    if (retry) {
      await this.#ctx.storage.setAlarm(Date.now() + this.#retryMs);
    }
  }
}

export { HarnessObject };
