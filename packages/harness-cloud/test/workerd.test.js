import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { createSyncClient } from "@chealt/harness-sync";
import { MemorySessionStore } from "@chealt/harness-store/interface";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { sign } from "../src/auth.js";

// The Worker in workerd, with a real SQLite-backed Durable Object and D1.
let mf;
let url;

beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [new URL("../src/worker.js", import.meta.url).pathname],
    target: "browser",
    format: "esm",
  });
  if (!build.success) {
    throw new AggregateError(build.logs, "bundling the worker failed");
  }
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: await build.outputs[0].text(),
      compatibilityDate: "2026-05-01",
      durableObjects: { SESSIONS: { className: "SessionObject", useSQLite: true } },
      d1Databases: ["DB"],
      bindings: {
        SESSION_SECRET: "test-secret",
        ALLOWED_REPOSITORIES: "chealt/pi",
        UI_ORIGIN: "https://ui.test",
      },
    })
  );
  url = String(await mf.ready).replace(/\/$/, "");
  const db = await mf.getD1Database("DB");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const name of readdirSync(migrations).toSorted()) {
    const migration = readFileSync(new URL(name, migrations), "utf8");
    for (const statement of migration.replace(/--.*$/gm, "").split(";")) {
      if (statement.trim() !== "") {
        await db.prepare(statement).run();
      }
    }
  }
}, 60_000);

afterAll(async () => {
  await mf?.dispose();
});

describe("workerd", () => {
  test("logs in with a device code, syncs, lists and pulls", async () => {
    const start = await (await fetch(`${url}/v1/auth/device`, { method: "POST" })).json();
    const approve = await fetch(`${url}/v1/auth/device/approve`, {
      method: "POST",
      headers: { cookie: `chealt_session=${await sign("test-secret", { user: "alice" })}` },
      body: JSON.stringify({ userCode: start.userCode }),
    });
    expect(approve.status).toBe(200);
    const { token } = await (
      await fetch(`${url}/v1/auth/device/token`, {
        method: "POST",
        body: JSON.stringify({ deviceCode: start.deviceCode }),
      })
    ).json();

    const client = createSyncClient({ url, token, batchSize: 2 });
    const entries = [
      { type: "session", id: "s1", cwd: "/project", version: 3 },
      ...Array.from({ length: 5 }, (_, n) => ({ type: "message", id: `e${n}` })),
    ];
    expect(await client.push("s1", entries)).toEqual({ sequence: 6, pushed: 6 });
    expect(await client.push("s1", entries)).toEqual({ sequence: 6, pushed: 0 });
    await expect(
      client.push("s1", [...entries.slice(0, 2), { type: "message", id: "x" }])
    ).rejects.toMatchObject({ code: "conflict" });

    const listed = await (
      await fetch(`${url}/sessions`, { headers: { authorization: `Bearer ${token}` } })
    ).json();
    expect(listed).toMatchObject([{ id: "s1", cwd: "/project", sequence: 6 }]);
    const store = new MemorySessionStore();
    await client.pull("s1", store);
    expect(store.read("s1")).toEqual(entries);
    expect((await fetch(`${url}/sessions`)).status).toBe(401);
  }, 30_000);

  test("starts passkey ceremonies for the UI's origin", async () => {
    const post = (path, body) =>
      fetch(`${url}${path}`, { method: "POST", body: JSON.stringify(body) });
    const register = await (
      await post("/v1/accounts/register/options", { username: "alice" })
    ).json();
    expect(register.options.rp.id).toBe("ui.test");
    expect(register.options.user.name).toBe("alice");
    expect(register.challengeId).toBeString();
    const login = await (await post("/v1/accounts/login/options", {})).json();
    expect(login.options.rpId).toBe("ui.test");
  });
});
