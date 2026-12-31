import { describe, expect, test } from "bun:test";
import { createSyncClient } from "@chealt/harness-sync";
import { COOKIE_NAME, sign } from "../src/auth.js";
import { LEASE_TTL_MS, PRESENCE_TTL_MS, normalizeRemote } from "../src/runners.js";
import { createTestCloud } from "./fakes.js";

const BASE = "https://cloud.test";

const log = (count) => [
  { type: "session", id: "s1", cwd: "/project", version: 3, timestamp: "2026-01-01T00:00:00.000Z" },
  ...Array.from({ length: count }, (_, n) => ({
    type: "message",
    id: `e${n}`,
    message: { role: "user", content: `prompt ${n}` },
  })),
];

/** A cloud with a clock the test moves, and alice's cookie and two device tokens. */
const setup = async (options = {}) => {
  let clock = Date.parse("2026-01-01T00:00:00Z");
  const cloud = createTestCloud({ now: () => clock, ...options });
  const cookie = `${COOKIE_NAME}=${await sign("test-secret", { user: "alice" }, { now: clock })}`;
  const call = async (path, { method = "GET", body, token } = {}) => {
    const response = await cloud.fetch(
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          ...(token === undefined ? { cookie } : { authorization: `Bearer ${token}` }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    );
    return { status: response.status, body: await response.json() };
  };
  const laptop = await issue(cloud, "laptop");
  const ci = await issue(cloud, "ci");
  const clientFor = (token) =>
    createSyncClient({
      url: BASE,
      token,
      origin: { runtime: "local", host: "mac" },
      fetch: (url, init) => cloud.fetch(new Request(url, init)),
    });
  await clientFor(laptop.token).push("s1", log(1));
  return {
    cloud,
    call,
    laptop,
    ci,
    clientFor,
    advance: (ms) => {
      clock += ms;
    },
  };
};

/** A device token for alice, inserted the way a device-code login stores it. */
const issue = async (cloud, label) => {
  const token = `chs_${label}`;
  const id = `tok-${label}`;
  const { sha256 } = await import("../src/auth.js");
  cloud.env.DB.raw
    .query(
      "INSERT INTO tokens (id, hash, owner, kind, label, created_at) VALUES (?, ?, 'user:alice', 'device', ?, 0)"
    )
    .run(id, await sha256(token), label);
  return { token, id };
};

const githubRunner = {
  kind: "github",
  label: "CI",
  config: { repository: "chealt/pi", workflow: "continue.yml" },
  secret: "github_pat_secret",
};

describe("runners", () => {
  test("a signed-in user adds, lists and removes runners, never seeing the secret again", async () => {
    const { cloud, call, laptop } = await setup();
    const added = await call("/v1/runners", { method: "POST", body: githubRunner });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      kind: "github",
      label: "CI",
      config: { repository: "chealt/pi", workflow: "continue.yml" },
      hasSecret: true,
      available: true,
    });
    expect(JSON.stringify(added.body)).not.toContain("github_pat_secret");
    const stored = cloud.env.DB.raw.query("SELECT secret FROM runners").get();
    expect(stored.secret).toStartWith("v1.");
    expect(stored.secret).not.toContain("github_pat_secret");

    const device = await call("/v1/runners", {
      method: "POST",
      body: { kind: "device", label: "Laptop", config: { tokenId: laptop.id } },
    });
    expect(device.body).toMatchObject({ kind: "device", hasSecret: false });

    expect((await call("/v1/runners")).body.map((runner) => runner.label)).toEqual([
      "CI",
      "Laptop",
    ]);
    expect((await call(`/v1/runners/${added.body.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await call("/v1/runners")).body.map((runner) => runner.label)).toEqual(["Laptop"]);
  });

  test("refuses invalid runners and runner changes from tokens", async () => {
    const { call, laptop } = await setup();
    const add = (body, token) => call("/v1/runners", { method: "POST", body, token });
    expect((await add({ ...githubRunner, kind: "gitlab" })).status).toBe(400);
    expect((await add({ ...githubRunner, secret: "" })).status).toBe(400);
    expect((await add({ ...githubRunner, config: { repository: "pi" } })).status).toBe(400);
    for (const config of [
      { repository: "./pi", workflow: "continue.yml" },
      { repository: "chealt/..", workflow: "continue.yml" },
      { repository: "chealt/pi", workflow: "../continue.yml" },
      { repository: "chealt/pi", workflow: "ci/continue.yml" },
      { repository: "chealt/pi", workflow: "continue" },
    ]) {
      expect((await add({ ...githubRunner, config })).status).toBe(400);
    }
    expect(
      (await add({ kind: "cloudflare", label: "W", config: { url: "http://x" }, secret: "t" }))
        .status
    ).toBe(400);
    expect(
      (await add({ kind: "device", label: "D", config: { tokenId: "someone-else" } })).status
    ).toBe(400);
    // The CLI adds runners with its device token; a sync token can't.
    expect((await add(githubRunner, laptop.token)).status).toBe(201);
    const sync = await call("/v1/tokens", { method: "POST", body: { label: "CI" } });
    expect((await add(githubRunner, sync.body.token)).status).toBe(403);
  });

  test("registers a Cloudflare runner Worker by URL and token", async () => {
    const verified = [];
    const { cloud, call } = await setup({
      verifiers: {
        cloudflare: async (check) => {
          verified.push(check);
        },
      },
    });
    const add = (config, secret = "worker-token") =>
      call("/v1/runners", {
        method: "POST",
        body: { kind: "cloudflare", label: "W", config, secret },
      });
    for (const url of [
      "http://w.test",
      "https://user:pass@w.test",
      "https://w.test/?token=x",
      "not a url",
    ]) {
      expect((await add({ url })).status).toBe(400);
    }
    expect((await add({ url: "https://w.test" }, "")).status).toBe(400);

    const added = await add({ url: "https://w.test/harness/" });
    expect(added.status).toBe(201);
    expect(verified).toEqual([
      { config: { url: "https://w.test/harness" }, secret: "worker-token" },
    ]);
    // The Worker gets its own token to claim jobs with, shown once.
    expect(added.body).toMatchObject({
      kind: "cloudflare",
      config: { url: "https://w.test/harness" },
      hasSecret: true,
      available: true,
      tokenSecret: "HARNESS_RUNNER_TOKEN",
      token: expect.stringMatching(/^chs_/),
    });
    expect(JSON.stringify(added.body)).not.toContain("worker-token");
    expect(cloud.env.DB.raw.query("SELECT secret FROM runners").get().secret).not.toContain(
      "worker-token"
    );
    const [listed] = (await call("/v1/runners")).body;
    expect(listed).toMatchObject({ id: added.body.id, kind: "cloudflare", available: true });
    expect(listed.token).toBeUndefined();
  });

  test("checks the provider token before saving the runner", async () => {
    const checked = [];
    const { cloud, call } = await setup({
      verifiers: {
        github: async ({ config, secret }) => {
          checked.push({ config, secret });
          if (secret === "revoked") {
            throw new Error("GitHub workflow continue.yml: the token is invalid or expired");
          }
        },
      },
    });
    const refused = await call("/v1/runners", {
      method: "POST",
      body: { ...githubRunner, secret: "revoked" },
    });
    expect(refused).toMatchObject({
      status: 400,
      body: {
        code: "token_refused",
        error:
          "The github token was refused: GitHub workflow continue.yml: the token is invalid or expired",
      },
    });
    expect(cloud.env.DB.raw.query("SELECT count(*) AS n FROM runners").get().n).toBe(0);
    expect((await call("/v1/runners", { method: "POST", body: githubRunner })).status).toBe(201);
    expect(checked.at(-1)).toEqual({
      config: githubRunner.config,
      secret: "github_pat_secret",
    });
  });

  test("a CI runner gets its own API token, shown once and revoked with it", async () => {
    const { call } = await setup();
    const added = await call("/v1/runners", { method: "POST", body: githubRunner });
    expect(added.body).toMatchObject({ tokenSecret: "CHEALT_SYNC_TOKEN", available: true });
    expect(added.body.token).toStartWith("chs_");
    expect((await call("/v1/runners")).body[0].token).toBeUndefined();

    const job = (
      await call("/v1/sessions/s1/continue", { method: "POST", body: { runnerId: added.body.id } })
    ).body;
    const token = added.body.token;
    // It runs its runner's jobs, and nothing else of the API's runners and jobs.
    expect((await call("/v1/runners", { token })).status).toBe(403);
    expect((await call("/v1/jobs", { token })).status).toBe(403);
    expect(
      (
        await call("/v1/sessions/s1/continue", {
          method: "POST",
          token,
          body: { runnerId: added.body.id },
        })
      ).status
    ).toBe(403);
    expect((await call(`/v1/jobs/${job.id}/claim`, { method: "POST", token })).body).toMatchObject({
      state: "claimed",
    });
    await call(`/v1/jobs/${job.id}/finish`, { method: "POST", token, body: {} });

    const other = (
      await call("/v1/runners", { method: "POST", body: { ...githubRunner, label: "Other" } })
    ).body;
    const otherJob = (
      await call("/v1/sessions/s1/continue", { method: "POST", body: { runnerId: other.id } })
    ).body;
    expect((await call(`/v1/jobs/${otherJob.id}/claim`, { method: "POST", token })).status).toBe(
      404
    );
    expect((await call("/v1/prekeys/alice", { token })).status).toBe(403);
    expect(
      (
        await call("/v1/prekeys/alice/devices/1", {
          method: "PUT",
          token,
          body: { deviceId: "1" },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await call("/v1/reader-key/alice", {
          method: "PUT",
          token,
          body: { publicKey: "pub", wrappedKeys: {} },
        })
      ).status
    ).toBe(403);

    await call(`/v1/runners/${added.body.id}`, { method: "DELETE" });
    expect((await call(`/v1/jobs/${job.id}`, { token })).status).toBe(401);
  });

  test("a runner whose API token was revoked is unavailable", async () => {
    const { cloud, call } = await setup();
    await call("/v1/runners", { method: "POST", body: githubRunner });
    cloud.env.DB.raw.query("UPDATE tokens SET revoked_at = 1 WHERE kind = 'runner'").run();
    expect((await call("/v1/runners")).body[0]).toMatchObject({
      available: false,
      reason: "The runner's API token was revoked",
    });
  });

  test("shows a token's last characters, and is unavailable once it expires", async () => {
    let expiresAt = Date.parse("2026-01-02T00:00:00Z");
    const { call, advance } = await setup({
      verifiers: { github: async () => ({ expiresAt }) },
    });
    const { body: added } = await call("/v1/runners", { method: "POST", body: githubRunner });
    expect(added).toMatchObject({
      secretHint: "cret",
      secretExpiresAt: "2026-01-02T00:00:00.000Z",
      available: true,
    });
    advance(24 * 60 * 60 * 1000);
    expect((await call("/v1/runners")).body[0]).toMatchObject({
      available: false,
      reason: "Its access token expired; replace it",
    });

    expiresAt = Date.parse("2026-03-01T00:00:00Z");
    const replaced = await call(`/v1/runners/${added.id}`, {
      method: "PATCH",
      body: { secret: "github_pat_renewed" },
    });
    expect(replaced.body).toMatchObject({ id: added.id, secretHint: "ewed", available: true });
    expect(replaced.body.token).toBeUndefined();
  });

  test("a runner whose token the provider refuses is unavailable until it's replaced", async () => {
    const secrets = [];
    const { call, laptop } = await setup({
      verifiers: {
        github: async ({ secret }) => {
          if (secret === "bad-token") {
            throw new Error("the token is invalid");
          }
        },
      },
      dispatchers: {
        github: async ({ secret }) => {
          secrets.push(secret);
          if (secret === githubRunner.secret) {
            throw Object.assign(new Error("the token is invalid or expired"), { refused: true });
          }
        },
      },
    });
    const { body: runner } = await call("/v1/runners", { method: "POST", body: githubRunner });
    const dispatch = () =>
      call("/v1/sessions/s1/continue", { method: "POST", body: { runnerId: runner.id } });
    expect((await dispatch()).body.state).toBe("failed");
    expect((await call("/v1/runners")).body[0]).toMatchObject({
      available: false,
      reason: "Its access token was refused; replace it",
    });
    expect((await dispatch()).status).toBe(409);

    const replace = (secret, id = runner.id) =>
      call(`/v1/runners/${id}`, { method: "PATCH", body: { secret } });
    expect((await replace("bad-token")).body.code).toBe("token_refused");
    expect((await replace("")).status).toBe(400);
    expect((await replace("github_pat_new", "nope")).status).toBe(404);
    expect((await call("/v1/runners")).body[0].available).toBe(false);
    expect((await replace("github_pat_new")).body.available).toBe(true);
    expect((await dispatch()).body.state).toBe("dispatched");
    expect(secrets).toEqual([githubRunner.secret, "github_pat_new"]);

    const { body: device } = await call("/v1/runners", {
      method: "POST",
      body: { kind: "device", label: "Laptop", config: { tokenId: laptop.id } },
    });
    expect((await replace("anything", device.id)).status).toBe(400);
  });

  test("a self-hosted runner's health decides whether it's available, checked now and then", async () => {
    let reason = "The Worker can't be reached";
    let checks = 0;
    const { call, advance } = await setup({
      healthChecks: {
        cloudflare: async ({ config, secret }) => {
          expect([config.url, secret]).toEqual(["https://w.example.dev", "worker-token"]);
          checks += 1;
          return reason;
        },
      },
    });
    const { body: runner } = await call("/v1/runners", {
      method: "POST",
      body: {
        kind: "cloudflare",
        label: "Worker",
        config: { url: "https://w.example.dev" },
        secret: "worker-token",
      },
    });
    expect((await call("/v1/runners")).body[0]).toMatchObject({ available: false, reason });
    const refused = await call("/v1/sessions/s1/continue", {
      method: "POST",
      body: { runnerId: runner.id },
    });
    expect(refused).toMatchObject({ status: 409, body: { code: "unavailable", reason } });
    expect(checks).toBe(1);

    reason = undefined;
    advance(30_000);
    expect((await call("/v1/runners")).body[0].available).toBe(true);
    expect(checks).toBe(2);
  });

  test("a signed-out device's runner is unavailable, with the reason", async () => {
    const { call, laptop } = await setup();
    await call("/v1/runners", {
      method: "POST",
      body: { kind: "device", label: "Laptop", config: { tokenId: laptop.id } },
    });
    await call(`/v1/tokens/${laptop.id}`, { method: "DELETE" });
    expect((await call("/v1/runners")).body[0]).toMatchObject({
      available: false,
      reason: "The device was signed out",
    });
  });
});

describe("jobs", () => {
  const continueOn = async (call, runner, body = {}) =>
    call("/v1/sessions/s1/continue", { method: "POST", body: { runnerId: runner, ...body } });

  test("without a dispatcher, a job stays queued until a runner claims it", async () => {
    const { call, ci } = await setup();
    const runner = (await call("/v1/runners", { method: "POST", body: githubRunner })).body;
    const job = await continueOn(call, runner.id, { prompt: "Fix the tests" });
    expect(job.status).toBe(201);
    expect(job.body).not.toHaveProperty("warning");
    expect(job.body).toMatchObject({
      sessionId: "s1",
      runnerId: runner.id,
      state: "queued",
      prompt: "Fix the tests",
    });

    const claimed = await call(`/v1/jobs/${job.body.id}/claim`, {
      method: "POST",
      token: ci.token,
    });
    expect(claimed.body).toMatchObject({ state: "claimed", sessionId: "s1", heartbeatSeconds: 30 });
    expect(
      (await call(`/v1/jobs/${job.body.id}/heartbeat`, { method: "POST", token: ci.token })).body
    ).toMatchObject({ state: "running" });
    const finished = await call(`/v1/jobs/${job.body.id}/finish`, {
      method: "POST",
      token: ci.token,
      body: { ok: true },
    });
    expect(finished.body).toMatchObject({ state: "done" });
    expect((await call(`/v1/jobs?sessionId=s1`)).body.map((item) => item.state)).toEqual(["done"]);
  });

  test("a dispatcher gets the job, the runner and its decrypted token", async () => {
    const calls = [];
    const { call } = await setup({
      dispatchers: {
        github: async (dispatch) => {
          calls.push(dispatch);
        },
        cloudflare: async () => {
          throw new Error("the Worker answered 500");
        },
      },
    });
    const runner = (await call("/v1/runners", { method: "POST", body: githubRunner })).body;
    const job = await continueOn(call, runner.id);
    expect(job.body.state).toBe("dispatched");
    expect(calls).toEqual([
      {
        job: expect.objectContaining({ id: job.body.id, sessionId: "s1", state: "queued" }),
        runner: expect.objectContaining({ id: runner.id, kind: "github" }),
        secret: "github_pat_secret",
      },
    ]);

    const worker = (
      await call("/v1/runners", {
        method: "POST",
        body: { kind: "cloudflare", label: "W", config: { url: "https://w.test" }, secret: "t" },
      })
    ).body;
    // The first job holds the session until it ends: a second one waits.
    expect((await continueOn(call, worker.id)).body).toMatchObject({ code: "busy" });
  });

  test("a failing dispatcher fails the job", async () => {
    const { call } = await setup({
      dispatchers: {
        github: async () => {
          throw new Error("the workflow is disabled");
        },
      },
    });
    const runner = (await call("/v1/runners", { method: "POST", body: githubRunner })).body;
    expect((await continueOn(call, runner.id)).body).toMatchObject({
      state: "failed",
      error: "Dispatch failed: the workflow is disabled",
    });
  });

  test("the lease lets only the claiming runner write to the session", async () => {
    const { call, laptop, ci, clientFor } = await setup();
    const runner = (await call("/v1/runners", { method: "POST", body: githubRunner })).body;
    const job = (await continueOn(call, runner.id)).body;
    await call(`/v1/jobs/${job.id}/claim`, { method: "POST", token: ci.token });

    const refused = await call("/v1/sync/sessions/s1/entries", {
      method: "POST",
      token: laptop.token,
      body: { from: 2, entries: log(2).slice(2), metadata: {} },
    });
    expect(refused).toMatchObject({ status: 409, body: { code: "leased", jobId: job.id } });
    expect(await clientFor(ci.token).push("s1", log(2))).toMatchObject({ pushed: 1 });
    expect(
      (await call(`/v1/jobs/${job.id}/heartbeat`, { method: "POST", token: laptop.token })).status
    ).toBe(403);

    await call(`/v1/jobs/${job.id}/finish`, { method: "POST", token: ci.token, body: {} });
    expect(await clientFor(laptop.token).push("s1", log(3))).toMatchObject({ pushed: 1 });
  });

  test("a lease that isn't renewed expires the job and releases the session", async () => {
    const { call, laptop, ci, clientFor, advance } = await setup();
    const runner = (await call("/v1/runners", { method: "POST", body: githubRunner })).body;
    const job = (await continueOn(call, runner.id)).body;
    await call(`/v1/jobs/${job.id}/claim`, { method: "POST", token: ci.token });
    advance(LEASE_TTL_MS);

    expect(await clientFor(laptop.token).push("s1", log(2))).toMatchObject({ pushed: 1 });
    const heartbeat = await call(`/v1/jobs/${job.id}/heartbeat`, {
      method: "POST",
      token: ci.token,
    });
    expect(heartbeat).toMatchObject({
      status: 409,
      body: { code: "lease_lost", state: "expired" },
    });
    expect((await call(`/v1/jobs/${job.id}`)).body).toMatchObject({
      state: "expired",
      error: "The lease expired",
    });
    // The session is free for another job.
    expect((await continueOn(call, runner.id)).status).toBe(201);
  });

  test("a job is claimed once, and a failure is recorded", async () => {
    const { call, laptop, ci } = await setup();
    const runner = (await call("/v1/runners", { method: "POST", body: githubRunner })).body;
    const job = (await continueOn(call, runner.id)).body;
    await call(`/v1/jobs/${job.id}/claim`, { method: "POST", token: ci.token });
    expect(
      (await call(`/v1/jobs/${job.id}/claim`, { method: "POST", token: laptop.token })).body
    ).toMatchObject({ code: "not_claimable" });
    expect(
      (
        await call(`/v1/jobs/${job.id}/finish`, {
          method: "POST",
          token: ci.token,
          body: { ok: false, error: "The model is unavailable" },
        })
      ).body
    ).toMatchObject({ state: "failed", error: "The model is unavailable" });
  });

  test("continuing warns about code left uncommitted", async () => {
    const { call, laptop, clientFor } = await setup();
    const runner = (await call("/v1/runners", { method: "POST", body: githubRunner })).body;
    await clientFor(laptop.token).push("s1", [
      ...log(1),
      {
        type: "custom",
        id: "g1",
        customType: "chealt-harness-git-state",
        data: { remote: null, branch: "fix", head: "abc", uncommitted: 2 },
      },
    ]);
    // The laptop pushed the session, so it still has the files.
    await call("/v1/runners", {
      method: "POST",
      body: { kind: "device", label: "Laptop", config: { tokenId: laptop.id } },
    });
    const listed = (await call("/v1/runners?sessionId=s1")).body;
    expect(listed.map(({ label, warning }) => [label, warning?.uncommitted])).toEqual([
      ["CI", 2],
      ["Laptop", undefined],
    ]);
    expect((await call("/v1/runners")).body[0].warning).toBeUndefined();
    expect((await continueOn(call, runner.id)).body.warning).toMatchObject({
      source: "git",
      uncommitted: 2,
    });
  });

  test("continue needs one of the user's sessions and runners", async () => {
    const { call } = await setup();
    const runner = (await call("/v1/runners", { method: "POST", body: githubRunner })).body;
    expect(
      (
        await call("/v1/sessions/nope/continue", {
          method: "POST",
          body: { runnerId: runner.id },
        })
      ).status
    ).toBe(404);
    expect((await continueOn(call, "nope")).status).toBe(400);
    expect((await continueOn(call, runner.id, { prompt: 42 })).status).toBe(400);
  });
});

describe("device presence", () => {
  const addLaptop = async (call, laptop) =>
    (
      await call("/v1/runners", {
        method: "POST",
        body: { kind: "device", label: "Laptop", config: { tokenId: laptop.id } },
      })
    ).body;
  const report = (call, laptop, body = {}) =>
    call("/v1/presence", {
      method: "POST",
      token: laptop.token,
      body: { host: "mac", repositories: [{ path: "/project" }], ...body },
    });

  test("a device without a daemon is unavailable until it reports", async () => {
    const { call, laptop } = await setup();
    const runner = await addLaptop(call, laptop);
    expect(runner).toMatchObject({
      available: false,
      reason: "The device isn't running chealt-harness daemon",
    });
    const reported = await report(call, laptop);
    expect(reported.status).toBe(200);
    expect(reported.body).toMatchObject({ heartbeatSeconds: 15, ttlSeconds: 45, jobs: [] });
    expect((await call("/v1/runners")).body[0]).toMatchObject({
      available: true,
      host: "mac",
      lastSeenAt: "2026-01-01T00:00:00.000Z",
    });
  });

  test("a daemon that starts registers its device as a runner, once", async () => {
    const { call, laptop } = await setup();
    await report(call, laptop, { register: true });
    await report(call, laptop, { register: true });
    const { body: runners } = await call("/v1/runners");
    expect(runners).toHaveLength(1);
    expect(runners[0]).toMatchObject({
      kind: "device",
      label: "laptop",
      config: { tokenId: laptop.id },
      available: true,
    });
    const job = await call("/v1/sessions/s1/continue", {
      method: "POST",
      body: { runnerId: runners[0].id },
    });
    expect(job.status).toBe(201);
    expect((await report(call, laptop)).body.jobs).toMatchObject([{ cwd: "/project" }]);
    // Removing it sticks while the daemon keeps reporting.
    await call(`/v1/runners/${runners[0].id}`, { method: "DELETE" });
    await report(call, laptop);
    expect((await call("/v1/runners")).body).toEqual([]);
  });

  test("a device that stops heartbeating is offline once the presence expires", async () => {
    const { call, laptop, advance } = await setup();
    await addLaptop(call, laptop);
    await report(call, laptop);
    advance(PRESENCE_TTL_MS);
    expect((await call("/v1/runners")).body[0].available).toBe(true);
    advance(1);
    expect((await call("/v1/runners")).body[0]).toMatchObject({
      available: false,
      reason: "The device is offline or asleep",
      lastSeenAt: "2026-01-01T00:00:00.000Z",
    });
    await report(call, laptop);
    expect((await call("/v1/runners")).body[0].available).toBe(true);
  });

  test("a daemon that shuts down marks the device unavailable at once", async () => {
    const { call, laptop } = await setup();
    await addLaptop(call, laptop);
    await report(call, laptop);
    expect((await report(call, laptop, { state: "stopped" })).body.jobs).toEqual([]);
    expect((await call("/v1/runners")).body[0]).toMatchObject({
      available: false,
      reason: "The device's daemon stopped",
    });
  });

  test("a session's repository must be on the device to continue there", async () => {
    const { call, laptop } = await setup();
    const runner = await addLaptop(call, laptop);
    await report(call, laptop, { repositories: [{ path: "/elsewhere" }] });
    expect((await call("/v1/runners")).body[0].available).toBe(true);
    expect((await call("/v1/runners?sessionId=s1")).body[0]).toMatchObject({
      available: false,
      reason: "The repository is not on this device",
    });
    const refused = await call("/v1/sessions/s1/continue", {
      method: "POST",
      body: { runnerId: runner.id },
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: "unavailable",
      reason: "The repository is not on this device",
    });
    expect((await call("/v1/runners?sessionId=nope")).status).toBe(404);

    await report(call, laptop);
    expect((await call("/v1/runners?sessionId=s1")).body[0].available).toBe(true);
  });

  test("matches a session's git remote to the device's clone, wherever it is", async () => {
    const { call, laptop, clientFor } = await setup();
    const runner = await addLaptop(call, laptop);
    await clientFor(laptop.token).push("s1", [
      ...log(1),
      {
        type: "custom",
        id: "g1",
        customType: "chealt-harness-git-state",
        data: { remote: "git@github.com:chealt/pi.git", branch: "main", uncommitted: 0 },
      },
    ]);
    await report(call, laptop, { repositories: [{ path: "/project" }] });
    expect((await call("/v1/runners?sessionId=s1")).body[0]).toMatchObject({
      available: false,
      reason: "The repository is not on this device",
    });
    await report(call, laptop, {
      repositories: [{ path: "/Users/me/pi", remote: "https://github.com/chealt/pi" }],
    });
    expect((await call("/v1/runners?sessionId=s1")).body[0].available).toBe(true);

    const job = await call("/v1/sessions/s1/continue", {
      method: "POST",
      body: { runnerId: runner.id, prompt: "Go on" },
    });
    expect(job.body.state).toBe("queued");
    const { body } = await report(call, laptop, {
      repositories: [{ path: "/Users/me/pi", remote: "https://github.com/chealt/pi" }],
    });
    expect(body.jobs).toEqual([
      expect.objectContaining({ id: job.body.id, sessionId: "s1", cwd: "/Users/me/pi" }),
    ]);
  });

  test("a session with no recorded repository can't continue on a device", async () => {
    const { call, laptop, clientFor } = await setup();
    const runner = await addLaptop(call, laptop);
    await clientFor(laptop.token).push("s2", [
      {
        type: "session",
        id: "s2",
        version: 3,
        timestamp: "2026-01-01T00:00:00.000Z",
      },
    ]);
    await report(call, laptop);
    expect((await call("/v1/runners?sessionId=s2")).body[0]).toMatchObject({
      available: false,
      reason: "The repository is not on this device",
    });
    const refused = await call("/v1/sessions/s2/continue", {
      method: "POST",
      body: { runnerId: runner.id },
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: "unavailable",
      reason: "The repository is not on this device",
    });
  });

  test("only devices report presence, with valid repositories", async () => {
    const { call, laptop } = await setup();
    expect(
      (await call("/v1/presence", { method: "POST", body: { repositories: [] } })).status
    ).toBe(403);
    expect((await report(call, laptop, { repositories: "x" })).status).toBe(400);
    expect((await report(call, laptop, { repositories: [{}] })).status).toBe(400);
    expect((await report(call, laptop, { state: "asleep" })).status).toBe(400);
  });

  test("normalizes git remotes", () => {
    expect(normalizeRemote("git@github.com:chealt/pi.git")).toBe("github.com/chealt/pi");
    expect(normalizeRemote("https://GitHub.com/chealt/pi.git/")).toBe("github.com/chealt/pi");
    expect(normalizeRemote("ssh://git@bitbucket.org/team/repo.git")).toBe(
      "bitbucket.org/team/repo"
    );
    expect(normalizeRemote("")).toBeUndefined();
  });
});
