import { describe, expect, test } from "bun:test";
import { createSyncClient, deviceLogin } from "@chealt/harness-sync";
import { AccountObject } from "../src/account-object.js";
import { COOKIE_NAME, sign } from "../src/auth.js";
import { createTestCloud } from "./fakes.js";

const BASE = "https://cloud.test";

/** Reads SSE frames from `response` until `count` `session` events arrived. */
const readSessions = async (response, count) => {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const sessions = [];
  let buffer = "";
  while (sessions.length < count) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const lines = frame.split("\n");
      if (lines.includes("event: session")) {
        const data = lines.find((line) => line.startsWith("data: "));
        sessions.push(JSON.parse(data.slice("data: ".length)));
      }
    }
  }
  await reader.cancel();
  return sessions;
};

const notify = (object, body) =>
  object.fetch(
    new Request("https://account/notify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  );

describe("AccountObject", () => {
  test("fans a notified session out to every open stream", async () => {
    const object = new AccountObject();
    const first = await object.fetch(new Request("https://account/events"));
    const second = await object.fetch(new Request("https://account/events"));
    expect(first.headers.get("content-type")).toContain("text/event-stream");
    const reads = [readSessions(first, 2), readSessions(second, 2)];
    expect(await (await notify(object, { session: { id: "s1", running: true } })).json()).toEqual({
      delivered: 2,
    });
    await notify(object, { session: { id: "s1", running: false } });
    const expected = [
      { id: "s1", running: true },
      { id: "s1", running: false },
    ];
    expect(await Promise.all(reads)).toEqual([expected, expected]);
  });

  test("drops closed streams and rejects malformed notifications", async () => {
    const object = new AccountObject();
    const stream = await object.fetch(new Request("https://account/events"));
    await stream.body.cancel();
    expect(await (await notify(object, { session: { id: "s1" } })).json()).toEqual({
      delivered: 0,
    });
    expect((await notify(object, { session: {} })).status).toBe(400);
    expect((await object.fetch(new Request("https://account/nope"))).status).toBe(404);
  });
});

describe("session list fan-out", () => {
  test("a push notifies its owner's account with the session's list item", async () => {
    const cloud = createTestCloud();
    const fetch = (url, init) => cloud.fetch(new Request(url, init));
    const { token } = await deviceLogin({
      url: BASE,
      label: "test",
      fetch,
      sleep: async () => {},
      onCode: async ({ userCode }) => {
        await fetch(`${BASE}/v1/auth/device/approve`, {
          method: "POST",
          headers: {
            cookie: `${COOKIE_NAME}=${await sign("test-secret", { user: "alice" })}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ userCode }),
        });
      },
    });
    const account = cloud.env.ACCOUNTS.get(cloud.env.ACCOUNTS.idFromName("user:alice"));
    const events = readSessions(await account.fetch(new Request("https://account/events")), 1);
    const other = cloud.env.ACCOUNTS.get(cloud.env.ACCOUNTS.idFromName("user:bob"));
    const client = createSyncClient({
      url: BASE,
      token,
      origin: { runtime: "local", host: "mac" },
      fetch,
    });
    await client.push("s1", [
      {
        type: "session",
        id: "s1",
        cwd: "/project",
        version: 3,
        timestamp: "2026-01-01T00:00:00.000Z",
      },
      { type: "message", id: "e0", message: { role: "user", content: "Fix the bug" } },
    ]);
    const [session] = await events;
    const listed = await (
      await fetch(`${BASE}/sessions`, { headers: { authorization: `Bearer ${token}` } })
    ).json();
    expect(session).toEqual(listed[0]);
    expect(session).toMatchObject({
      id: "s1",
      owner: "user:alice",
      prompt: "Fix the bug",
      running: true,
    });
    expect(await (await notify(other, { session: { id: "x" } })).json()).toEqual({
      delivered: 0,
    });
  });

  test("a failing account object does not fail the push", async () => {
    const errors = [];
    const cloud = createTestCloud({ onError: (error) => errors.push(error) });
    let fail = () => {
      throw new Error("account down");
    };
    cloud.env.ACCOUNTS.get = () => ({ fetch: async () => fail() });
    const fetch = (url, init) => cloud.fetch(new Request(url, init));
    const { token } = await deviceLogin({
      url: BASE,
      label: "test",
      fetch,
      sleep: async () => {},
      onCode: async ({ userCode }) => {
        await fetch(`${BASE}/v1/auth/device/approve`, {
          method: "POST",
          headers: {
            cookie: `${COOKIE_NAME}=${await sign("test-secret", { user: "alice" })}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ userCode }),
        });
      },
    });
    const client = createSyncClient({ url: BASE, token, origin: { runtime: "local" }, fetch });
    expect(await client.push("s1", [{ type: "session", id: "s1", version: 3 }])).toMatchObject({
      sequence: 1,
    });
    fail = () => new Response(null, { status: 500 });
    expect(await client.push("s2", [{ type: "session", id: "s2", version: 3 }])).toMatchObject({
      sequence: 1,
    });
    expect(errors.map((error) => error.message)).toEqual([
      "account down",
      "The account object answered 500 for user:alice",
    ]);
  });
});

describe("GET /sessions/events", () => {
  const cookie = async (user) => `${COOKIE_NAME}=${await sign("test-secret", { user })}`;
  const account = (cloud, owner) => cloud.env.ACCOUNTS.get(cloud.env.ACCOUNTS.idFromName(owner));

  test("merges the session events of every owner the user may read", async () => {
    const cloud = createTestCloud({ env: { ORG_MEMBERS: "chealt:alice" } });
    const response = await cloud.fetch(
      new Request(`${BASE}/sessions/events`, { headers: { cookie: await cookie("alice") } })
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const events = readSessions(response, 2);
    // Wait until the per-owner streams are open.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      await (await notify(account(cloud, "user:bob"), { session: { id: "b" } })).json()
    ).toEqual({ delivered: 0 });
    await notify(account(cloud, "user:alice"), { session: { id: "a", owner: "user:alice" } });
    await notify(account(cloud, "github:chealt"), { session: { id: "c", owner: "github:chealt" } });
    expect(await events).toEqual([
      { id: "a", owner: "user:alice" },
      { id: "c", owner: "github:chealt" },
    ]);
  });

  test("streams a push to its owner's subscriber, also under /v1", async () => {
    const cloud = createTestCloud();
    const fetch = (url, init) => cloud.fetch(new Request(url, init));
    const { token } = await deviceLogin({
      url: BASE,
      label: "test",
      fetch,
      sleep: async () => {},
      onCode: async ({ userCode }) => {
        await fetch(`${BASE}/v1/auth/device/approve`, {
          method: "POST",
          headers: { cookie: await cookie("alice"), "content-type": "application/json" },
          body: JSON.stringify({ userCode }),
        });
      },
    });
    const response = await fetch(`${BASE}/v1/sessions/events?token=${token}`);
    expect(response.status).toBe(200);
    const events = readSessions(response, 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const client = createSyncClient({ url: BASE, token, origin: { runtime: "local" }, fetch });
    await client.push("s1", [{ type: "session", id: "s1", cwd: "/p", version: 3 }]);
    const listed = await (
      await fetch(`${BASE}/sessions`, { headers: { authorization: `Bearer ${token}` } })
    ).json();
    expect(await events).toEqual([listed[0]]);
  });

  test("needs a reader, and stops the owner streams when the client leaves", async () => {
    const cloud = createTestCloud();
    expect((await cloud.fetch(new Request(`${BASE}/sessions/events`))).status).toBe(401);
    const response = await cloud.fetch(
      new Request(`${BASE}/sessions/events`, { headers: { cookie: await cookie("alice") } })
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    await response.body.cancel();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      await (await notify(account(cloud, "user:alice"), { session: { id: "a" } })).json()
    ).toEqual({ delivered: 0 });
  });
});
