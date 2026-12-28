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

const JOB_SCHEMA =
  "CREATE TABLE IF NOT EXISTS harness_jobs (job_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, step TEXT NOT NULL, prompt TEXT, prompt_before INTEGER)";

const RUN_ROUTE = /^\/sessions\/([^/]+)\/(prompt|resume)$/;
/** Where the Worker hands this object a harness-cloud job (see `worker.js`). */
const JOB_ROUTE = "/runner/jobs";
/** Answers from harness-cloud that mean the job is no longer this runner's. */
const LOST_CODES = new Set(["not_claimable", "lease_lost", "leased"]);

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

/**
 * How to reach harness-cloud: the `HARNESS_CLOUD` service binding, which
 * only works in harness-cloud's own Cloudflare account, or its public URL in
 * `HARNESS_CLOUD_URL`. `{ url, fetch }`, or undefined with neither.
 */
const cloudAccess = (env, { binding = env.HARNESS_CLOUD, url } = {}) => {
  if (binding !== undefined) {
    return {
      url: (url ?? DEFAULT_SYNC_URL).replace(/\/+$/, ""),
      fetch: (input, init) => binding.fetch(input, init),
    };
  }
  const publicUrl = url ?? env.HARNESS_CLOUD_URL;
  return publicUrl
    ? { url: publicUrl.replace(/\/+$/, ""), fetch: (input, init) => fetch(input, init) }
    : undefined;
};

/**
 * The harness-cloud runner this object continues jobs as, when the Worker
 * can reach harness-cloud (`cloudAccess`) and has a `HARNESS_RUNNER_TOKEN`.
 */
const defaultRunner = (env, runner) => {
  if (runner === false) {
    return undefined;
  }
  const access = cloudAccess(env, runner);
  const token = runner?.token ?? env.HARNESS_RUNNER_TOKEN;
  return access === undefined || !token ? undefined : { ...access, token };
};

/** The continuous sync to harness-cloud, when the Worker can reach it. */
const defaultSync = (env, sync, runner) => {
  if (sync === false) {
    return undefined;
  }
  if (sync?.client !== undefined) {
    return sync.client;
  }
  const access =
    sync?.binding === undefined && sync?.url === undefined && runner !== undefined
      ? runner
      : cloudAccess(env, sync);
  // A registered runner pushes with its runner token: while it holds a
  // session's lease, harness-cloud takes writes from that token only.
  const token =
    sync?.token ?? runner?.token ?? (env.HARNESS_RUNNER_TOKEN || env.HARNESS_SYNC_TOKEN);
  if (access === undefined || !token) {
    return undefined;
  }
  return createSyncClient({
    url: access.url,
    token,
    origin: detectOrigin(env, { runtime: "cloudflare", host: sync?.host }),
    fetch: access.fetch,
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
 * - `configDefaults`: the harness config (`{ model, thinking, tools,
 *   simplifiedEnglish }`).
 * - `harnessOptions`: more `openDurableHarness` options (`modelRuntime`,
 *   `customTools`, `extensionFactories`, …). `agentDir` defaults to
 *   `/tmp/pi-agent`.
 * - `sync`: `false`, `{ client }` or `{ binding, token, url, host }`. By
 *   default sessions sync to harness-cloud through the `HARNESS_CLOUD`
 *   service binding, or at `HARNESS_CLOUD_URL` without one, with the
 *   `HARNESS_SYNC_TOKEN` secret.
 * - `runner`: `false` or `{ binding, token, url }`. By default the object
 *   continues harness-cloud jobs (README: Run as a runner) through the
 *   same binding or URL with the `HARNESS_RUNNER_TOKEN` secret, when it is
 *   set; sessions then sync with that token too.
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
  #runner;
  #retryMs = DEFAULT_RETRY_MS;
  #maxResumeAttempts = DEFAULT_MAX_RESUME_ATTEMPTS;
  #onError = (error) => console.error(error);

  constructor(ctx, env, options = {}) {
    this.#ctx = ctx;
    this.#env = env;
    this.#options = options;
    this.#store = new ObservableSessionStore(new DurableObjectSessionStore(ctx.storage));
    ctx.storage.sql.exec(RUN_SCHEMA);
    ctx.storage.sql.exec(JOB_SCHEMA);
    // A run that an eviction cut short resumes from the alarm. The alarm
    // survives an eviction; this covers an object that lost it.
    ctx.blockConcurrencyWhile?.(async () => {
      const pending = this.#pendingRuns().length + this.#pendingJobs().length;
      if (pending > 0 && (await ctx.storage.getAlarm()) === null) {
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
      this.#runner = defaultRunner(this.#env, options.runner);
      const client = defaultSync(this.#env, options.sync, this.#runner);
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

  #pendingJobs() {
    return this.#ctx.storage.sql
      .exec("SELECT job_id, session_id, step, prompt, prompt_before FROM harness_jobs")
      .toArray();
  }

  async #startRun(id) {
    this.#ctx.storage.sql.exec(
      "INSERT INTO harness_runs (session_id, attempts) VALUES (?, 0) ON CONFLICT (session_id) DO UPDATE SET attempts = 0",
      id
    );
    await this.#ctx.storage.setAlarm(Date.now());
  }

  async #call(method, path, body) {
    const response = await this.#handler.fetch(
      new Request(`https://harness${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    );
    return { status: response.status, body: await response.json().catch(() => undefined) };
  }

  /** `POST /runner/jobs` `{ jobId, sessionId }`: record the job and start it from the alarm. */
  async #acceptJob(request) {
    if (this.#runner === undefined) {
      return json({ error: "This Worker is not a runner: set HARNESS_RUNNER_TOKEN" }, 503);
    }
    const body = await request.json().catch(() => undefined);
    const jobId = body?.jobId;
    const sessionId = body?.sessionId;
    if (typeof jobId !== "string" || jobId === "" || typeof sessionId !== "string") {
      return json({ error: "expected { jobId, sessionId }" }, 400);
    }
    this.#ctx.storage.sql.exec(
      "INSERT INTO harness_jobs (job_id, session_id, step) VALUES (?, ?, 'queued') ON CONFLICT (job_id) DO NOTHING",
      jobId,
      sessionId
    );
    await this.#ctx.storage.setAlarm(Date.now());
    return json({ jobId, accepted: true }, 202);
  }

  /** `POST <cloud>/v1/jobs/<id>/<action>` with the runner token. */
  async #jobCall(jobId, action, body) {
    const runner = this.#runner;
    const response = await runner.fetch(
      `${runner.url}/v1/jobs/${encodeURIComponent(jobId)}/${action}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${runner.token}`, "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
      }
    );
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(
        `${action} of job ${jobId} failed: ${result.error ?? `HTTP ${response.status}`}`
      );
      error.code = result.code;
      throw error;
    }
    return result;
  }

  async #runAndWait(handler, path, body) {
    const started = await this.#call("POST", path, body);
    if (started.status !== 202) {
      throw new Error(started.body?.error ?? `${path} answered ${started.status}`);
    }
    await handler.idle(decodeURIComponent(path.split("/")[2]));
  }

  /**
   * Continue a harness-cloud job, like `chealt-harness continue --job`:
   * claim it (leasing the session to this runner), pull the session, resume
   * it and send the job's prompt while renewing the lease, push it and
   * finish the job. Each step is recorded, so the alarm picks a job an
   * eviction cut short up where it stopped.
   */
  async #runJob(
    handler,
    { job_id: jobId, session_id: sessionId, step, prompt, prompt_before: promptBefore }
  ) {
    const sql = this.#ctx.storage.sql;
    const setStep = (next) =>
      sql.exec("UPDATE harness_jobs SET step = ? WHERE job_id = ?", next, jobId);
    const path = `/sessions/${encodeURIComponent(sessionId)}`;
    const sendPrompt = async () => {
      const before = (this.#store.read(sessionId) ?? []).length;
      sql.exec(
        "UPDATE harness_jobs SET step = 'prompting', prompt_before = ? WHERE job_id = ?",
        before,
        jobId
      );
      await this.#runAndWait(handler, `${path}/prompt`, { text: prompt });
      setStep("prompted");
    };
    let timer;
    let lost;
    try {
      let heartbeatSeconds = 30;
      if (step === "queued") {
        const claimed = await this.#jobCall(jobId, "claim");
        heartbeatSeconds = claimed.heartbeatSeconds ?? heartbeatSeconds;
        prompt =
          typeof claimed.prompt === "string" && claimed.prompt !== "" ? claimed.prompt : null;
        sql.exec(
          "UPDATE harness_jobs SET step = 'claimed', prompt = ? WHERE job_id = ?",
          prompt,
          jobId
        );
        step = "claimed";
      }
      await this.#jobCall(jobId, "heartbeat");
      timer = setInterval(() => {
        this.#jobCall(jobId, "heartbeat").catch((error) => {
          if (error.code === "lease_lost") {
            lost = error;
          }
          this.#onError(error);
        });
      }, heartbeatSeconds * 1000);
      if (step === "claimed") {
        const client = createSyncClient({
          url: this.#runner.url,
          token: this.#runner.token,
          origin: detectOrigin(this.#env, { runtime: "cloudflare" }),
          fetch: this.#runner.fetch,
        });
        await client.pull(sessionId, this.#store);
        setStep("pulled");
        step = "pulled";
      }
      await this.#runAndWait(handler, `${path}/resume`);
      if (step === "prompting") {
        const entries = this.#store.read(sessionId) ?? [];
        if (typeof promptBefore === "number" && entries.length > promptBefore) {
          setStep("prompted");
        } else {
          await sendPrompt();
        }
      } else if (step === "pulled" && prompt !== null) {
        await sendPrompt();
      }
      const session = await this.#call("GET", path);
      if (session.body?.needsResume) {
        throw new Error("The run did not finish");
      }
      clearInterval(timer);
      timer = undefined;
      if (lost !== undefined) {
        throw lost;
      }
      await this.#sync?.flush();
      await this.#jobCall(jobId, "finish", { ok: true });
    } catch (error) {
      this.#onError(error);
      if (!LOST_CODES.has(error?.code) && lost === undefined) {
        const message = error instanceof Error ? error.message : String(error);
        await this.#sync?.flush().catch(() => undefined);
        await this.#jobCall(jobId, "finish", { ok: false, error: message }).catch((finishError) =>
          this.#onError(finishError)
        );
      }
    } finally {
      if (timer !== undefined) {
        clearInterval(timer);
      }
      sql.exec("DELETE FROM harness_jobs WHERE job_id = ?", jobId);
    }
  }

  async fetch(request) {
    const handler = await this.#ensureReady();
    if (request.method === "POST" && new URL(request.url).pathname === JOB_ROUTE) {
      return this.#acceptJob(request);
    }
    const response = await handler.fetch(request);
    const run = RUN_ROUTE.exec(new URL(request.url).pathname);
    if (request.method === "POST" && run !== null && response.status === 202) {
      await this.#startRun(decodeURIComponent(run[1]));
    }
    return response;
  }

  /**
   * Continue the harness-cloud jobs handed to this object; wait for every
   * recorded run, and resume the ones an eviction interrupted.
   */
  async alarm() {
    const handler = await this.#ensureReady();
    if (this.#runner !== undefined) {
      for (const job of this.#pendingJobs()) {
        await this.#runJob(handler, job);
      }
    }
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
