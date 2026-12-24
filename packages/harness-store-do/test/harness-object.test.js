import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendArtifacts } from "@chealt/harness-store/interface";
import { createMemorySyncServer, createSyncClient } from "@chealt/harness-sync";
import { COOKIE_NAME, sha256, sign } from "../../harness-cloud/src/auth.js";
import { createProviders } from "../../harness-cloud/src/providers.js";
import { createTestCloud } from "../../harness-cloud/test/fakes.js";
import { HarnessObject } from "../src/harness-object.js";
import { createHarnessWorker } from "../src/worker.js";
import { durableObjectContext } from "./fakes.js";
import { testOptions } from "./fixtures/worker.js";

const cleanups = [];
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()();
  }
});

const agentDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-store-do-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** A `HarnessObject` on the fake storage, with the faux model's script. */
const object = ({ ctx = durableObjectContext(), responses = [], env = {}, options = {} } = {}) => {
  const harness = new HarnessObject(
    ctx,
    { AGENT_DIR: agentDir(), FAUX_RESPONSES: JSON.stringify(responses), ...env },
    async (bindings) => ({ ...(await testOptions(bindings)), ...options })
  );
  const call = async (method, path, body) => {
    const response = await harness.fetch(
      new Request(`https://harness${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    );
    return { status: response.status, body: await response.json() };
  };
  return { ctx, harness, call };
};

const runs = (ctx) => ctx.sql.exec("SELECT * FROM harness_runs").toArray();

const lastText = (entries) =>
  entries
    .filter((entry) => entry.type === "message" && entry.message.role === "assistant")
    .at(-1)
    ?.message.content.find((part) => part.type === "text")?.text;

describe("HarnessObject", () => {
  test("records a run and its alarm, and the alarm waits for it", async () => {
    const { ctx, harness, call } = object({ responses: ["hello"] });
    const { body } = await call("POST", "/sessions", { id: "s1" });
    expect(body.id).toBe("s1");
    expect(ctx.alarm.at).toBeNull();
    expect((await call("POST", "/sessions/s1/prompt", { text: "hi" })).status).toBe(202);
    expect(ctx.alarm.at).not.toBeNull();
    expect(runs(ctx)).toEqual([{ session_id: "s1", attempts: 0 }]);

    await harness.alarm();
    expect(runs(ctx)).toEqual([]);
    expect(lastText(harness.store.read("s1"))).toBe("hello");
  });

  test("a new instance resumes a run an eviction interrupted", async () => {
    const first = object({ responses: [{ tool: "wait" }] });
    await first.call("POST", "/sessions", { id: "s1" });
    await first.call("POST", "/sessions/s1/prompt", { text: "wait" });
    while (
      !first.harness.store.read("s1").some((entry) => entry.message?.stopReason === "toolUse")
    ) {
      await Bun.sleep(10);
    }
    // Evicted: the alarm is lost too, so the next instance sets it.
    first.ctx.alarm.at = null;

    const ctx = durableObjectContext({ sql: first.ctx.sql });
    const second = object({ ctx, responses: ["done"] });
    await Bun.sleep(0);
    expect(ctx.alarm.at).not.toBeNull();
    await second.harness.alarm();
    expect(runs(ctx)).toEqual([]);
    const entries = second.harness.store.read("s1");
    expect(lastText(entries)).toBe("done");
    expect(entries.find((entry) => entry.message?.role === "toolResult")?.message.isError).toBe(
      true
    );
  });

  test("gives up on a run evicted too often, leaving it resumable", async () => {
    const first = object();
    await first.call("POST", "/sessions", { id: "s1" });
    const { store } = first.harness;
    store.append("s1", {
      type: "message",
      id: "u1",
      parentId: store.read("s1").at(-1).id,
      timestamp: new Date().toISOString(),
      message: { role: "user", content: [{ type: "text", text: "hi" }], timestamp: Date.now() },
    });
    first.ctx.sql.exec("INSERT INTO harness_runs (session_id, attempts) VALUES ('s1', 2)");

    const errors = [];
    const { ctx, harness, call } = object({
      ctx: durableObjectContext({ sql: first.ctx.sql }),
      options: { maxResumeAttempts: 2, onError: (error) => errors.push(error.message) },
    });
    await harness.alarm();
    expect(runs(ctx)).toEqual([]);
    expect(errors).toEqual(["Gave up resuming session s1 after 2 attempts"]);
    expect((await call("GET", "/sessions/s1")).body.needsResume).toBe(true);
  });

  test("syncs sessions through the HARNESS_CLOUD service binding", async () => {
    const server = createMemorySyncServer({ token: "sync-token" });
    const binding = { fetch: (input, init) => server.fetch(new Request(input, init)) };
    const { harness, call } = object({
      responses: ["hello"],
      env: { HARNESS_CLOUD: binding, HARNESS_SYNC_TOKEN: "sync-token" },
    });
    await call("POST", "/sessions", { id: "s1" });
    await call("POST", "/sessions/s1/prompt", { text: "hi" });
    await harness.alarm();
    const synced = server.sessions.get("s1");
    expect(synced.entries).toEqual(harness.store.read("s1"));
    expect(synced.metadata.origin).toMatchObject({ runtime: "cloudflare" });
    expect(synced.metadata).not.toHaveProperty("artifacts");
  });

  test("syncs to HARNESS_CLOUD_URL without the service binding", async () => {
    const cloud = createMemorySyncServer({ token: "sync-token" });
    const server = Bun.serve({ port: 0, fetch: (request) => cloud.fetch(request) });
    try {
      const { harness, call } = object({
        responses: ["hello"],
        env: { HARNESS_CLOUD_URL: `${server.url.origin}/`, HARNESS_SYNC_TOKEN: "sync-token" },
      });
      await call("POST", "/sessions", { id: "s1" });
      await call("POST", "/sessions/s1/prompt", { text: "hi" });
      await harness.alarm();
      expect(cloud.sessions.get("s1").entries).toEqual(harness.store.read("s1"));
    } finally {
      server.stop(true);
    }
  });

  test("continues a session as a registered harness-cloud runner", async () => {
    const workerUrl = "https://runner.example.workers.dev";
    let runner;
    const worker = createHarnessWorker();
    // harness-cloud's real Cloudflare provider, calling the Worker in front of `runner`.
    const providers = createProviders({
      fetch: (url, init) =>
        worker.fetch(new Request(url, init), {
          HARNESS_TOKEN: "worker-token",
          HARNESS_CLOUD: binding,
          HARNESS_RUNNER_TOKEN: "runner-token",
          HARNESS: { idFromName: (name) => name, get: () => runner.harness },
        }),
    });
    const cloud = createTestCloud(providers);
    const binding = { fetch: (input, init) => cloud.fetch(new Request(input, init)) };
    const cookie = `${COOKIE_NAME}=${await sign("test-secret", { user: "alice" })}`;
    const api = async (path, method = "GET", body) => {
      const response = await cloud.fetch(
        new Request(`https://harness-cloud${path}`, {
          method,
          headers: { cookie, "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      );
      return { status: response.status, body: await response.json() };
    };
    cloud.env.DB.raw
      .query(
        "INSERT INTO tokens (id, hash, owner, kind, label, created_at) VALUES ('tok-laptop', ?, 'user:alice', 'device', 'laptop', 0)"
      )
      .run(await sha256("chs_laptop"));

    // A session from another machine, synced to the cloud.
    const laptop = object({
      responses: ["hello"],
      env: { HARNESS_CLOUD: binding, HARNESS_SYNC_TOKEN: "chs_laptop" },
    });
    await laptop.call("POST", "/sessions", { id: "s1" });
    await laptop.call("POST", "/sessions/s1/prompt", { text: "hi" });
    await laptop.harness.alarm();

    // Registered by URL and token: the cloud checks the Worker first.
    expect(
      (
        await api("/v1/runners", "POST", {
          kind: "cloudflare",
          label: "Worker",
          config: { url: workerUrl },
          secret: "wrong",
        })
      ).body
    ).toMatchObject({ code: "token_refused" });
    const registered = await api("/v1/runners", "POST", {
      kind: "cloudflare",
      label: "Worker",
      config: { url: workerUrl },
      secret: "worker-token",
    });
    expect(registered.status).toBe(201);
    runner = object({
      responses: ["continued"],
      env: { HARNESS_CLOUD: binding, HARNESS_RUNNER_TOKEN: registered.body.token },
    });

    const job = await api("/v1/sessions/s1/continue", "POST", {
      runnerId: registered.body.id,
      prompt: "go on",
    });
    expect(job.body.state).toBe("dispatched");
    expect(runner.ctx.alarm.at).not.toBeNull();
    await runner.harness.alarm();

    expect((await api(`/v1/jobs/${job.body.id}`)).body.state).toBe("done");
    expect(lastText(runner.harness.store.read("s1"))).toBe("continued");
    const pulled = await createSyncClient({
      url: "https://harness-cloud",
      token: "chs_laptop",
      origin: { runtime: "local", host: "mac" },
      fetch: binding.fetch,
    }).pull("s1", { read: () => undefined, write: () => {} });
    // Pushed back with the runner's token while it held the lease.
    expect(pulled.sequence).toBe(runner.harness.store.read("s1").length);
    expect(runner.ctx.sql.exec("SELECT * FROM harness_jobs").toArray()).toEqual([]);
  });

  test("refuses jobs without a runner token", async () => {
    const { call, ctx } = object();
    expect((await call("POST", "/runner/jobs", { jobId: "j1", sessionId: "s1" })).status).toBe(503);
    expect(ctx.alarm.at).toBeNull();
  });

  test("stores session artifacts and syncs them in the metadata", async () => {
    const server = createMemorySyncServer({ token: "sync-token" });
    const binding = { fetch: (input, init) => server.fetch(new Request(input, init)) };
    const { harness, call } = object({
      responses: ["hello", "again"],
      env: { HARNESS_CLOUD: binding, HARNESS_SYNC_TOKEN: "sync-token" },
    });
    await call("POST", "/sessions", { id: "s1" });
    await call("POST", "/sessions/s1/prompt", { text: "hi" });
    await harness.alarm();
    appendArtifacts(harness.store, "s1", { commits: ["abc"], prs: ["https://x/pull/1"] });
    await call("POST", "/sessions/s1/prompt", { text: "more" });
    await harness.alarm();

    const synced = server.sessions.get("s1");
    expect(synced.entries).toEqual(harness.store.read("s1"));
    expect(synced.metadata.artifacts).toEqual({
      commits: ["abc"],
      issues: [],
      prs: ["https://x/pull/1"],
    });
  });
});
