import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendArtifacts } from "@chealt/harness-store/interface";
import { createMemorySyncServer } from "@chealt/harness-sync";
import { HarnessObject } from "../src/harness-object.js";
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
