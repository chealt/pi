/**
 * `chealt-harness continue --job <id>`: what every runner (a device, a
 * GitHub workflow, a Bitbucket pipeline, a Cloudflare Worker) runs to
 * continue a session. It claims the job, which leases the session to this
 * runner so no one else writes to it; pulls the session; resumes it and
 * sends the job's prompt, if any, renewing the lease meanwhile; pushes it
 * (the harness's own sync, on close) and finishes the job, as failed when
 * anything threw.
 *
 * - `url`, `token`: the sync server and this runner's API token.
 * - `client`: the sync client that pulls the session (the harness pushes
 *   with the configured one, which must use the same token).
 * - `openStore()`: the session store to pull into and run on.
 * - `openHarness({ store, sessionId })`: opens the durable harness.
 * - `fetch`, `setInterval`, `clearInterval`: replaceable in tests.
 *
 * Resolves to the finished job.
 */
const continueJob = async ({
  jobId,
  url,
  token,
  client,
  openStore,
  openHarness,
  fetch = globalThis.fetch,
  setInterval = globalThis.setInterval,
  clearInterval = globalThis.clearInterval,
  log = () => {},
}) => {
  const call = async (action, body) => {
    const response = await fetch(
      `${url.replace(/\/+$/, "")}/v1/jobs/${encodeURIComponent(jobId)}/${action}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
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
  };

  const job = await call("claim");
  log(`claimed job ${jobId} for session ${job.sessionId}`);
  let leaseLost;
  const heartbeat = async () => {
    try {
      await call("heartbeat");
    } catch (error) {
      if (error.code === "lease_lost") {
        leaseLost = error;
      }
      log(error.message);
    }
  };
  let timer;
  let store;
  let finishing = false;
  try {
    store = openStore();
    await heartbeat();
    if (leaseLost !== undefined) {
      throw leaseLost;
    }
    timer = setInterval(() => void heartbeat(), (job.heartbeatSeconds ?? 30) * 1000);
    await client.pull(job.sessionId, store);
    const harness = await openHarness({ store, sessionId: job.sessionId });
    try {
      await harness.resume();
      if (leaseLost !== undefined) {
        throw leaseLost;
      }
      if (typeof job.prompt === "string" && job.prompt !== "") {
        await harness.prompt(job.prompt);
      }
    } finally {
      await harness.close();
    }
    clearInterval(timer);
    timer = undefined;
    if (leaseLost !== undefined) {
      throw leaseLost;
    }
    finishing = true;
    return await call("finish", { ok: true });
  } catch (error) {
    if (timer !== undefined) {
      clearInterval(timer);
    }
    const message = error instanceof Error ? error.message : String(error);
    if (!finishing && leaseLost === undefined && error?.code !== "lease_lost") {
      await call("finish", { ok: false, error: message }).catch((finishError) =>
        log(finishError.message)
      );
    }
    throw error;
  } finally {
    store?.close?.();
  }
};

export { continueJob };
