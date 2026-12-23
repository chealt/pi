import { resolve } from "node:path";
import { readGitState } from "./git-state.js";

/** Until the server says otherwise (`heartbeatSeconds` of `POST /v1/presence`). */
const DEFAULT_HEARTBEAT_SECONDS = 15;

/**
 * The repositories the daemon offers, from `--repo` directories: `[{ path,
 * remote? }]`, with each one's `origin` remote, so a session continues in
 * the clone of its repository wherever it is on this device.
 */
const describeRepositories = async (directories, { read = readGitState } = {}) =>
  Promise.all(
    directories.map(async (directory) => {
      const path = resolve(directory);
      const state = await read(path);
      return typeof state?.remote === "string" ? { path, remote: state.remote } : { path };
    })
  );

/**
 * `chealt-harness daemon`: keeps this device present on the sync server so
 * sessions can continue on it. Every `heartbeatSeconds` it reports `{ host,
 * repositories }` to `POST /v1/presence`; a device that stops reporting
 * (asleep, unreachable) shows as unavailable within 45 seconds. It runs
 * each queued job the server hands back with `runJob(job)` (`chealt-harness
 * continue --job <id>` in the job's `cwd`), one at a time per job, and when
 * `signal` aborts it reports `stopped`, so the device shows as unavailable
 * at once, and resolves.
 *
 * `fetch`, `sleep` and `log` are replaceable in tests. A failed report is
 * logged and retried on the next beat.
 */
const runDaemon = async ({
  url,
  token,
  host,
  repositories,
  runJob,
  signal,
  fetch = globalThis.fetch,
  sleep = (ms, abort) =>
    new Promise((done) => {
      if (abort?.aborted === true) {
        done();
        return;
      }
      const finish = () => {
        clearTimeout(timer);
        abort?.removeEventListener("abort", finish);
        done();
      };
      const timer = setTimeout(finish, ms);
      abort?.addEventListener("abort", finish, { once: true });
    }),
  log = () => {},
}) => {
  const report = async (state) => {
    const response = await fetch(`${url.replace(/\/+$/, "")}/v1/presence`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ state, host, repositories }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(`Presence failed: ${body.error ?? `HTTP ${response.status}`}`);
    }
    return body;
  };

  const running = new Map();
  const start = (job) => {
    if (running.has(job.id)) {
      return;
    }
    if (typeof job.cwd !== "string") {
      log(`job ${job.id}: the session's repository is not on this device`);
      return;
    }
    log(`running job ${job.id} for session ${job.sessionId} in ${job.cwd}`);
    const run = Promise.resolve()
      .then(() => runJob(job))
      .then(
        () => log(`job ${job.id} ended`),
        (error) => log(`job ${job.id} failed: ${error instanceof Error ? error.message : error}`)
      )
      .finally(() => running.delete(job.id));
    running.set(job.id, run);
  };

  let heartbeatSeconds = DEFAULT_HEARTBEAT_SECONDS;
  let reported = false;
  while (signal?.aborted !== true) {
    try {
      const answer = await report("online");
      if (!reported) {
        log(`present as ${host}, offering ${repositories.length} repositories`);
        reported = true;
      }
      heartbeatSeconds = answer.heartbeatSeconds ?? heartbeatSeconds;
      for (const job of answer.jobs ?? []) {
        start(job);
      }
    } catch (error) {
      log(error instanceof Error ? error.message : String(error));
    }
    if (signal?.aborted === true) {
      break;
    }
    await sleep(heartbeatSeconds * 1000, signal);
  }
  try {
    await report("stopped");
  } catch (error) {
    log(error instanceof Error ? error.message : String(error));
  }
  await Promise.allSettled(running.values());
};

export { describeRepositories, runDaemon };
