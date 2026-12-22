import { describe, expect, test } from "bun:test";
import { MemorySessionStore } from "@chealt/harness-store/interface";
import {
  bitbucketPipelinesToken,
  createSyncClient,
  deviceLogin,
  githubActionsToken,
} from "@chealt/harness-sync";
import { COOKIE_NAME, base64url, sha256, sign } from "../src/auth.js";
import { createTestCloud } from "./fakes.js";

const BASE = "https://cloud.test";

const header = (id = "s1") => ({
  type: "session",
  id,
  cwd: "/project",
  version: 3,
  timestamp: "2026-01-01T00:00:00.000Z",
});
const entry = (n) => ({ type: "message", id: `e${n}`, message: { role: "user" } });
const log = (count, id = "s1") => [
  header(id),
  ...Array.from({ length: count }, (_, n) => entry(n)),
];

const userCookie = async (user) => `${COOKIE_NAME}=${await sign("test-secret", { user })}`;

/** A CLI token for `user`, through the device-code flow. */
const loginToken = async (cloud, user) => {
  const fetch = (url, init) => cloud.fetch(new Request(url, init));
  return (
    await deviceLogin({
      url: BASE,
      label: "test",
      fetch,
      sleep: async () => {},
      onCode: async ({ userCode }) => {
        const response = await cloud.fetch(
          new Request(`${BASE}/v1/auth/device/approve`, {
            method: "POST",
            headers: { cookie: await userCookie(user), "content-type": "application/json" },
            body: JSON.stringify({ userCode }),
          })
        );
        expect(response.status).toBe(200);
      },
    })
  ).token;
};

const clientFor = (cloud, token, options = {}) =>
  createSyncClient({
    url: BASE,
    token,
    origin: { runtime: "local", host: "mac" },
    fetch: (url, init) => cloud.fetch(new Request(url, init)),
    ...options,
  });

const get = (cloud, path, token) =>
  cloud.fetch(
    new Request(`${BASE}${path}`, {
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    })
  );

describe("sync protocol", () => {
  test("pushes in batches, replays are no-ops, and pulls in pages", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    const client = clientFor(cloud, token, { batchSize: 2 });
    expect(await client.status("s1")).toBeUndefined();
    expect(await client.push("s1", log(4))).toEqual({ sequence: 5, pushed: 5 });
    expect(await client.push("s1", log(4))).toEqual({ sequence: 5, pushed: 0 });
    expect(await client.push("s1", log(6))).toEqual({ sequence: 7, pushed: 2 });
    expect(await client.status("s1")).toMatchObject({
      sequence: 7,
      lastEntryId: "e5",
      metadata: { cwd: "/project", origin: { runtime: "local" }, status: "active" },
    });
    const store = new MemorySessionStore();
    expect(await client.pull("s1", store)).toEqual({ sequence: 7, pulled: 7 });
    expect(store.read("s1")).toEqual(log(6));
  });

  test("ignores entries it has, and answers conflicts and gaps with 409", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    const send = (from, entries) =>
      cloud.fetch(
        new Request(`${BASE}/v1/sync/sessions/s1/entries`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          body: JSON.stringify({ from, entries }),
        })
      );
    await send(0, log(2));
    expect(await (await send(1, log(3).slice(1))).json()).toEqual({ sequence: 4 });
    const gap = await send(9, [entry(9)]);
    expect(gap.status).toBe(409);
    expect(await gap.json()).toMatchObject({ code: "gap", sequence: 4 });
    const conflict = await send(1, [entry(7)]);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "conflict", sequence: 1 });
    expect((await send("x", [])).status).toBe(400);

    const client = clientFor(cloud, token);
    await expect(client.push("s1", [...log(2), entry(9)])).rejects.toMatchObject({
      code: "conflict",
    });
    const store = new MemorySessionStore();
    await client.pull("s1", store);
    expect(store.read("s1")).toEqual(log(3));
  });

  test("lists a session with its first user prompt", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    const prompt = (n, text) => ({
      type: "message",
      id: `e${n}`,
      message: { role: "user", content: [{ type: "text", text }] },
    });
    const client = clientFor(cloud, token, { batchSize: 1 });
    await client.push("s1", [header(), prompt(0, "  Fix the bug "), prompt(1, "Then more")]);
    const listed = await (await get(cloud, "/sessions", token)).json();
    expect(listed).toMatchObject([{ id: "s1", prompt: "Fix the bug" }]);
  });

  test("backfills an existing session's first prompt from its full log", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    const prompt = (n, text) => ({
      type: "message",
      id: `e${n}`,
      message: { role: "user", content: [{ type: "text", text }] },
    });
    const client = clientFor(cloud, token);
    await client.push("s1", [header(), prompt(0, "Fix the bug")]);
    // Sessions indexed before the prompt column existed have no prompt.
    await cloud.env.DB.prepare("UPDATE sessions SET prompt = NULL WHERE id = 's1'").run();
    await client.push("s1", [header(), prompt(0, "Fix the bug"), prompt(1, "Then more")]);
    const listed = await (await get(cloud, "/sessions", token)).json();
    expect(listed).toMatchObject([{ id: "s1", prompt: "Fix the bug" }]);
  });

  test("backfills a missing prompt when listing sessions", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    const prompt = (n, text) => ({
      type: "message",
      id: `e${n}`,
      message: { role: "user", content: [{ type: "text", text }] },
    });
    const client = clientFor(cloud, token);
    await client.push("s1", [header(), prompt(0, "Fix the bug")]);
    // An older session indexed before the prompt column, with no push since.
    await cloud.env.DB.prepare("UPDATE sessions SET prompt = NULL WHERE id = 's1'").run();
    const listed = await (await get(cloud, "/sessions", token)).json();
    expect(listed).toMatchObject([{ id: "s1", prompt: "Fix the bug" }]);
    const row = await cloud.env.DB.prepare("SELECT prompt FROM sessions WHERE id = 's1'").first();
    expect(row.prompt).toBe("Fix the bug");
  });

  test("resumes an interrupted push", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    let failAfter = 1;
    const client = createSyncClient({
      url: BASE,
      token,
      batchSize: 2,
      fetch: async (url, init) => {
        if (init?.method === "POST" && failAfter-- <= 0) {
          throw new Error("connection reset");
        }
        return cloud.fetch(new Request(url, init));
      },
    });
    await expect(client.push("s1", log(5))).rejects.toMatchObject({ retryable: true });
    expect((await client.status("s1")).sequence).toBe(2);
    failAfter = Infinity;
    expect(await client.push("s1", log(5))).toEqual({ sequence: 6, pushed: 4 });
  });
});

describe("auth", () => {
  test("rejects missing, unknown and revoked tokens", async () => {
    const cloud = createTestCloud();
    expect((await get(cloud, "/v1/sync/sessions/s1")).status).toBe(401);
    expect((await get(cloud, "/v1/sync/sessions/s1", "chs_nope")).status).toBe(401);
    expect((await get(cloud, "/sessions")).status).toBe(401);
    await expect(clientFor(cloud, "chs_nope").push("s1", log(1))).rejects.toMatchObject({
      code: "auth",
    });

    const token = await loginToken(cloud, "alice");
    expect((await get(cloud, "/v1/sync/sessions/s1", token)).status).toBe(404);
    const tokens = await (await get(cloud, "/v1/tokens", token)).json();
    expect(tokens).toHaveLength(1);
    const revoke = await cloud.fetch(
      new Request(`${BASE}/v1/tokens/${tokens[0].id}`, {
        method: "DELETE",
        headers: { cookie: await userCookie("alice") },
      })
    );
    expect(revoke.status).toBe(200);
    expect((await get(cloud, "/v1/sync/sessions/s1", token)).status).toBe(401);
  });

  test("lists devices with their running sessions and whether they sync", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    const idle = await loginToken(cloud, "alice");
    await clientFor(cloud, token).push("s1", log(2), { metadata: { status: "active" } });
    const devices = await (await get(cloud, "/v1/tokens", idle)).json();
    expect(devices).toHaveLength(2);
    const [busy, quiet] = devices.toSorted((a, b) => a.device_id - b.device_id);
    expect(busy).toMatchObject({ device_id: 1, running_sessions: 1, syncing: true });
    expect(typeof busy.last_seen_at).toBe("number");
    expect(quiet).toMatchObject({ device_id: 2, running_sessions: 0, syncing: false });
  });

  test("a signed-in user renames a device, trimmed and under 100 characters", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    const [{ id }] = await (await get(cloud, "/v1/tokens", token)).json();
    const cookie = await userCookie("alice");
    const rename = async (tokenId, label, headers = { cookie }) =>
      cloud.fetch(
        new Request(`${BASE}/v1/tokens/${tokenId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ label }),
        })
      );
    expect((await rename(id, "x", { authorization: `Bearer ${token}` })).status).toBe(403);
    expect((await rename(id, "  ")).status).toBe(400);
    expect((await rename(id, "x".repeat(100))).status).toBe(400);
    expect((await rename("nope", "Laptop")).status).toBe(404);
    expect((await rename(id, "x", { cookie: await userCookie("bob") })).status).toBe(404);
    const renamed = await rename(id, `  ${"x".repeat(99)}  `);
    expect(renamed.status).toBe(200);
    expect((await renamed.json()).label).toBe("x".repeat(99));
    expect((await rename(id, " Laptop ")).status).toBe(200);
    const [device] = await (await get(cloud, "/v1/tokens", token)).json();
    expect(device.label).toBe("Laptop");
  });

  test("a signed-in user creates a sync token for its own sessions, and revokes it", async () => {
    const cloud = createTestCloud();
    const create = async (headers, body = { label: "CI" }) =>
      cloud.fetch(
        new Request(`${BASE}/v1/tokens`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        })
      );
    const cookie = await userCookie("alice");
    expect((await create({})).status).toBe(401);
    const device = await loginToken(cloud, "alice");
    expect((await create({ authorization: `Bearer ${device}` })).status).toBe(403);
    expect((await create({ cookie }, { label: " " })).status).toBe(400);

    const created = await create({ cookie });
    expect(created.status).toBe(201);
    const { id, token, label } = await created.json();
    expect(token).toStartWith("chs_");
    expect(label).toBe("CI");

    await clientFor(cloud, token).push("s1", log(2));
    const post = (path, body, bearer) =>
      cloud.fetch(
        new Request(`${BASE}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
          body: JSON.stringify(body),
        })
      );
    expect((await get(cloud, "/v1/sync/sessions/s1", token)).status).toBe(200);
    expect((await get(cloud, "/v1/sync/sessions/s1/entries", token)).status).toBe(403);
    expect((await get(cloud, "/v1/sync/sessions/s1/entries", device)).status).toBe(200);
    await expect(
      clientFor(cloud, token).pull("s1", new MemorySessionStore())
    ).rejects.toBeDefined();
    expect(
      (await post("/v1/sync/sessions/s1/entries", { from: 2, entries: [] }, token)).status
    ).toBe(200);
    expect((await post("/v1/sync/sessions/s1/agent-events", { events: [] }, token)).status).toBe(
      200
    );
    await clientFor(cloud, device).push("s3", log(2, "s3"));
    expect(
      (await post("/v1/sync/sessions/s3/entries", { from: 0, entries: [] }, token)).status
    ).toBe(404);
    expect((await post("/v1/sync/sessions/s3/agent-events", { events: [] }, token)).status).toBe(
      404
    );
    expect((await get(cloud, "/v1/sync/sessions/s3", token)).status).toBe(404);
    expect((await get(cloud, "/v1/sync/sessions/s3/entries", token)).status).toBe(404);
    const sessions = await (
      await cloud.fetch(new Request(`${BASE}/sessions`, { headers: { cookie } }))
    ).json();
    expect(sessions.map((session) => session.id)).toContain("s1");
    expect((await get(cloud, "/sessions", token)).status).toBe(403);
    expect((await get(cloud, "/v1/tokens", token)).status).toBe(403);
    expect((await get(cloud, "/v1/prekeys/alice", token)).status).toBe(403);
    const reader = await cloud.fetch(
      new Request(`${BASE}/v1/reader-key/alice`, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ publicKey: "pub", wrappedKeys: {} }),
      })
    );
    expect(reader.status).toBe(403);

    const listed = await (await get(cloud, "/v1/tokens?kind=sync", device)).json();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id, kind: "sync", label: "CI" });
    expect(typeof listed[0].last_seen_at).toBe("number");
    expect(await (await get(cloud, "/v1/tokens", device)).json()).toHaveLength(1);

    const revoke = await cloud.fetch(
      new Request(`${BASE}/v1/tokens/${id}`, { method: "DELETE", headers: { cookie } })
    );
    expect(revoke.status).toBe(200);
    await expect(clientFor(cloud, token).push("s2", log(1, "s2"))).rejects.toMatchObject({
      code: "auth",
    });
  });

  test("rejects a forged or expired cookie", async () => {
    const cloud = createTestCloud();
    const forged = `${COOKIE_NAME}=${await sign("other-secret", { user: "alice" })}`;
    const expired = `${COOKIE_NAME}=${await sign("test-secret", { user: "alice" }, { ttlMs: -1 })}`;
    for (const cookie of [forged, expired, `${COOKIE_NAME}=garbage`]) {
      const response = await cloud.fetch(new Request(`${BASE}/sessions`, { headers: { cookie } }));
      expect(response.status).toBe(401);
    }
    const ok = await cloud.fetch(
      new Request(`${BASE}/sessions`, { headers: { cookie: await userCookie("alice") } })
    );
    expect(ok.status).toBe(200);
  });

  test("device login waits for approval by a signed-in user on the UI", async () => {
    const cloud = createTestCloud({ env: { UI_ORIGIN: "https://ui.test/" } });
    const post = (path, body, headers = {}) =>
      cloud.fetch(
        new Request(`${BASE}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        })
      );
    const start = await (await post("/v1/auth/device", {})).json();
    expect(start.verificationUriComplete).toBe(`https://ui.test/device?code=${start.userCode}`);
    const pending = await post("/v1/auth/device/token", { deviceCode: start.deviceCode });
    expect(await pending.json()).toMatchObject({ code: "authorization_pending" });

    const approve = { userCode: start.userCode.toLowerCase() };
    expect((await post("/v1/auth/device/approve", approve)).status).toBe(401);
    const token = await loginToken(cloud, "bob");
    expect(
      (await post("/v1/auth/device/approve", approve, { authorization: `Bearer ${token}` })).status
    ).toBe(403);
    const cookie = await userCookie("alice");
    expect((await post("/v1/auth/device/approve", approve, { cookie })).status).toBe(200);
    expect((await post("/v1/auth/device/approve", approve, { cookie })).status).toBe(404);
    const issued = await post("/v1/auth/device/token", { deviceCode: start.deviceCode });
    const { token: aliceToken, userId, deviceId } = await issued.json();
    expect(aliceToken).toStartWith("chs_");
    expect(userId).toBe("alice");
    expect(deviceId).toBe(1);
    const again = await post("/v1/auth/device/token", { deviceCode: start.deviceCode });
    expect(await again.json()).toMatchObject({ code: "expired_token" });
  });

  test("allocates a free Signal device id per account at device login", async () => {
    const cloud = createTestCloud();
    const post = (path, body, headers = {}) =>
      cloud.fetch(
        new Request(`${BASE}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        })
      );
    const cookie = await userCookie("alice");
    const login = async () => {
      const start = await (await post("/v1/auth/device", {})).json();
      await post("/v1/auth/device/approve", { userCode: start.userCode }, { cookie });
      return post("/v1/auth/device/token", { deviceCode: start.deviceCode });
    };
    const ids = [];
    let first;
    for (let i = 0; i < 127; i += 1) {
      const body = await (await login()).json();
      first ??= body;
      ids.push(body.deviceId);
    }
    expect(ids).toEqual(Array.from({ length: 127 }, (_, i) => i + 1));
    const full = await login();
    expect(full.status).toBe(409);
    expect(await full.json()).toMatchObject({ code: "too_many_devices" });

    const revoked = await cloud.fetch(
      new Request(`${BASE}/v1/tokens/${first.tokenId}`, { method: "DELETE", headers: { cookie } })
    );
    expect(revoked.status).toBeLessThan(300);
    expect(await (await login()).json()).toMatchObject({ userId: "alice", deviceId: 1 });
  });

  test("has no GitHub sign-in", async () => {
    const cloud = createTestCloud();
    for (const path of ["/auth/github/login", "/auth/github/callback", "/device"]) {
      expect((await cloud.fetch(new Request(`${BASE}${path}`))).status).toBe(404);
    }
  });
});

describe("GitHub Actions", () => {
  const issuer = "https://token.actions.githubusercontent.com";
  const keyPair = crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  );
  const encode = (value) => base64url(new TextEncoder().encode(JSON.stringify(value)));
  const jwt = async (claims, { kid = "k1", key } = {}) => {
    const { privateKey } = key ?? (await keyPair);
    const body = `${encode({ alg: "RS256", kid })}.${encode({
      iss: issuer,
      aud: "chealt-harness-sync",
      exp: Math.floor(Date.now() / 1000) + 300,
      repository: "chealt/pi",
      repository_owner: "chealt",
      run_id: "42",
      ...claims,
    })}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      privateKey,
      new TextEncoder().encode(body)
    );
    return `${body}.${base64url(signature)}`;
  };
  const github = async (url) => {
    if (String(url).endsWith("/.well-known/openid-configuration")) {
      return Response.json({ jwks_uri: `${issuer}/.well-known/jwks` });
    }
    const jwk = await crypto.subtle.exportKey("jwk", (await keyPair).publicKey);
    return Response.json({ keys: [{ ...jwk, kid: "k1" }] });
  };
  const exchange = (cloud, token) =>
    cloud.fetch(
      new Request(`${BASE}/v1/auth/github-actions`, {
        method: "POST",
        body: JSON.stringify({ token }),
      })
    );

  test("exchanges an OIDC token and syncs as the repository owner", async () => {
    const cloud = createTestCloud({ fetch: github, env: { ORG_MEMBERS: "chealt:alice" } });
    const env = {
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.test/t",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request",
    };
    const oidc = await jwt({});
    const fetch = (url, init) =>
      String(url).startsWith("https://oidc.test")
        ? Response.json({ value: oidc })
        : cloud.fetch(new Request(url, init));
    const client = createSyncClient({
      url: BASE,
      token: githubActionsToken({ url: BASE, env, fetch }),
      origin: { runtime: "github-actions", repo: "chealt/pi", runId: "42" },
      fetch,
    });
    await client.push("run1", log(1, "run1"));

    const alice = await loginToken(cloud, "alice");
    const listed = await (await get(cloud, "/sessions", alice)).json();
    expect(listed).toMatchObject([
      {
        id: "run1",
        owner: "github:chealt",
        tokenId: expect.any(String),
        metadata: { origin: { runtime: "github-actions" } },
      },
    ]);
    const bob = await loginToken(cloud, "bob");
    expect(await (await get(cloud, "/sessions", bob)).json()).toEqual([]);
  });

  test("rejects other repositories, bad signatures and wrong audiences", async () => {
    const cloud = createTestCloud({ fetch: github });
    expect((await exchange(cloud, await jwt({ repository: "evil/pi" }))).status).toBe(403);
    expect((await exchange(cloud, await jwt({ aud: "other" }))).status).toBe(401);
    expect((await exchange(cloud, await jwt({ exp: 1 }))).status).toBe(401);
    const other = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"]
    );
    expect((await exchange(cloud, await jwt({}, { key: other }))).status).toBe(401);
    expect((await exchange(cloud, "not-a-jwt")).status).toBe(401);
    const ok = await exchange(cloud, await jwt({}));
    expect(ok.status).toBe(200);
    expect(Date.parse((await ok.json()).expiresAt)).toBeGreaterThan(Date.now());
  });

  test("maps repositories to configured owners", async () => {
    const cloud = createTestCloud({
      fetch: github,
      env: {
        ALLOWED_REPOSITORIES: "chealt/*, other/x",
        REPOSITORY_OWNERS: "chealt/pi@7=github:alice, chealt/*=github:team",
      },
    });
    const ownerOf = async (claims) => {
      const response = await exchange(cloud, await jwt(claims));
      if (response.status !== 200) {
        return response.status;
      }
      const { token } = await response.json();
      const row = await cloud.env.DB.prepare("SELECT owner FROM tokens WHERE hash = ?")
        .bind(await sha256(token))
        .first();
      return row.owner;
    };
    expect(await ownerOf({ repository_owner_id: "7" })).toBe("github:alice");
    expect(await ownerOf({ repository_owner_id: 8 })).toBe("github:team");
    expect(await ownerOf({ repository: "chealt/web" })).toBe("github:team");
    expect(await ownerOf({ repository: "other/x", repository_owner: "other" })).toBe(403);
    expect(await ownerOf({ repository: "evil/pi" })).toBe(403);
  });

  test("short-lived tokens expire", async () => {
    let now = Date.now();
    const cloud = createTestCloud({ fetch: github, now: () => now });
    const { token } = await (await exchange(cloud, await jwt({}))).json();
    expect((await get(cloud, "/v1/sync/sessions/s1", token)).status).toBe(404);
    now += 2 * 60 * 60 * 1000;
    expect((await get(cloud, "/v1/sync/sessions/s1", token)).status).toBe(401);
  });
});

describe("Bitbucket Pipelines", () => {
  const keyPair = crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  );
  const encode = (value) => base64url(new TextEncoder().encode(JSON.stringify(value)));
  const issuerFor = (workspace) =>
    `https://api.bitbucket.org/2.0/workspaces/${workspace}/pipelines-config/identity/oidc`;
  const jwt = async (claims, { kid = "k1", key } = {}) => {
    const workspace = claims.workspace ?? "chealt";
    const { privateKey } = key ?? (await keyPair);
    const body = `${encode({ alg: "RS256", kid })}.${encode({
      iss: issuerFor(workspace),
      aud: "chealt-harness-sync",
      exp: Math.floor(Date.now() / 1000) + 300,
      workspace,
      repository: `${workspace}/pi`,
      workspace_uuid: "{workspace-uuid}",
      build_number: "42",
      ...claims,
    })}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      privateKey,
      new TextEncoder().encode(body)
    );
    return `${body}.${base64url(signature)}`;
  };
  const bitbucket = async (url) => {
    if (String(url).endsWith("/.well-known/openid-configuration")) {
      return Response.json({
        jwks_uri: `${String(url).replace("/.well-known/openid-configuration", "")}/.well-known/jwks`,
      });
    }
    const jwk = await crypto.subtle.exportKey("jwk", (await keyPair).publicKey);
    return Response.json({ keys: [{ ...jwk, kid: "k1" }] });
  };
  const exchange = (cloud, token) =>
    cloud.fetch(
      new Request(`${BASE}/v1/auth/bitbucket-pipelines`, {
        method: "POST",
        body: JSON.stringify({ token }),
      })
    );

  test("exchanges an OIDC token and syncs with its origin metadata", async () => {
    const cloud = createTestCloud({
      fetch: bitbucket,
      env: { BITBUCKET_REPOSITORY_OWNERS: "chealt/pi=user:alice" },
    });
    // A repository slug is combined with the workspace claim.
    const stringToken = await jwt({ workspace: "chealt", repository: "pi" });
    const env = { BITBUCKET_STEP_OIDC_TOKEN: stringToken };
    const fetch = (url, init) => cloud.fetch(new Request(url, init));
    const client = createSyncClient({
      url: BASE,
      token: bitbucketPipelinesToken({ url: BASE, env, fetch }),
      origin: {
        runtime: "bitbucket-pipelines",
        host: "{step}",
        repo: "chealt/pi",
        runId: "42",
      },
      fetch,
    });
    await client.push("run1", log(1, "run1"));

    const alice = await loginToken(cloud, "alice");
    const listed = await (await get(cloud, "/sessions", alice)).json();
    expect(listed).toMatchObject([
      {
        id: "run1",
        owner: "user:alice",
        metadata: {
          origin: {
            runtime: "bitbucket-pipelines",
            repo: "chealt/pi",
            runId: "42",
          },
        },
      },
    ]);
    const bob = await loginToken(cloud, "bob");
    expect(await (await get(cloud, "/sessions", bob)).json()).toEqual([]);
  });

  test("accepts Bitbucket's camelCase UUID claims", async () => {
    const cloud = createTestCloud({
      fetch: bitbucket,
      env: {
        BITBUCKET_ALLOWED_REPOSITORIES: "chealt/*",
        BITBUCKET_REPOSITORY_OWNERS:
          "chealt/{repo-uuid}@{workspace-uuid}=user:alice, chealt/*=bitbucket:team",
      },
    });
    const token = await jwt({
      workspace: undefined,
      repository: undefined,
      workspace_uuid: undefined,
      build_number: undefined,
      workspaceUuid: "{workspace-uuid}",
      repositoryUuid: "{repo-uuid}",
      stepUuid: "{step-uuid}",
      pipelineUuid: "{pipeline-uuid}",
    });
    const response = await exchange(cloud, token);
    expect(response.status).toBe(200);
    const { token: syncToken } = await response.json();
    const row = await cloud.env.DB.prepare("SELECT owner, label FROM tokens WHERE hash = ?")
      .bind(await sha256(syncToken))
      .first();
    expect(row).toEqual({
      owner: "user:alice",
      label: "chealt/{repo-uuid}#{pipeline-uuid}",
    });

    // Without an owner mapping, the workspace slug comes from the issuer.
    const defaultCloud = createTestCloud({
      fetch: bitbucket,
      env: { BITBUCKET_ALLOWED_REPOSITORIES: "chealt/*" },
    });
    const defaultToken = await jwt({
      workspace: undefined,
      repository: undefined,
      workspace_uuid: undefined,
      build_number: undefined,
      workspaceUuid: "{workspace-uuid}",
      repositoryUuid: "{repo-uuid}",
      pipelineUuid: "{pipeline-uuid}",
    });
    const ok = await exchange(defaultCloud, defaultToken);
    expect(ok.status).toBe(200);
    const { token: defaultSyncToken } = await ok.json();
    const defaultRow = await defaultCloud.env.DB.prepare("SELECT owner FROM tokens WHERE hash = ?")
      .bind(await sha256(defaultSyncToken))
      .first();
    expect(defaultRow.owner).toBe("bitbucket:chealt");
  });

  test("defaults the owner to bitbucket:<workspace> and rejects disallowed repositories", async () => {
    const cloud = createTestCloud({
      fetch: bitbucket,
      env: { BITBUCKET_ALLOWED_REPOSITORIES: "chealt/*, other/x" },
    });
    const ok = await exchange(cloud, await jwt({}));
    expect(ok.status).toBe(200);
    const { token } = await ok.json();
    const row = await cloud.env.DB.prepare("SELECT owner, kind, label FROM tokens WHERE hash = ?")
      .bind(await sha256(token))
      .first();
    expect(row).toMatchObject({ owner: "bitbucket:chealt", kind: "bitbucket-pipelines" });
    expect(row.label).toContain("chealt/pi");

    expect((await exchange(cloud, await jwt({ repository: "evil/pi" }))).status).toBe(403);
    expect((await exchange(cloud, await jwt({ workspace: "evil" }))).status).toBe(403);
  });

  test("rejects wrong issuer, audience, expiry, bad signatures and missing claims", async () => {
    const cloud = createTestCloud({ fetch: bitbucket });
    expect((await exchange(cloud, await jwt({ aud: "other" }))).status).toBe(401);
    expect((await exchange(cloud, await jwt({ exp: 1 }))).status).toBe(401);
    expect((await exchange(cloud, await jwt({ iss: "https://evil.test" }))).status).toBe(401);
    const other = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"]
    );
    expect((await exchange(cloud, await jwt({}, { key: other }))).status).toBe(401);
    expect((await exchange(cloud, "not-a-jwt")).status).toBe(401);
    expect((await exchange(cloud, await jwt({ repository: "" }))).status).toBe(401);
  });

  test("maps repositories to configured owners with workspace_uuid pins", async () => {
    const cloud = createTestCloud({
      fetch: bitbucket,
      env: {
        BITBUCKET_ALLOWED_REPOSITORIES: "chealt/*, other/x",
        BITBUCKET_REPOSITORY_OWNERS:
          "chealt/pi@{workspace-uuid}=user:alice, chealt/*=bitbucket:team",
      },
    });
    const ownerOf = async (claims) => {
      const response = await exchange(cloud, await jwt(claims));
      if (response.status !== 200) {
        return response.status;
      }
      const { token } = await response.json();
      const row = await cloud.env.DB.prepare("SELECT owner FROM tokens WHERE hash = ?")
        .bind(await sha256(token))
        .first();
      return row.owner;
    };
    expect(await ownerOf({ workspace_uuid: "{workspace-uuid}" })).toBe("user:alice");
    expect(await ownerOf({ workspace_uuid: "other-uuid" })).toBe("bitbucket:team");
    expect(await ownerOf({ repository: "chealt/web" })).toBe("bitbucket:team");
    expect(await ownerOf({ repository: "other/x" })).toBe(403);
    expect(await ownerOf({ repository: "evil/pi" })).toBe(403);
  });

  test("falls back to the GitHub allowlist and owner mapping when Bitbucket settings are blank", async () => {
    const cloud = createTestCloud({
      fetch: bitbucket,
      env: {
        ALLOWED_REPOSITORIES: "chealt/*",
        REPOSITORY_OWNERS: "chealt/*=user:alice",
        BITBUCKET_ALLOWED_REPOSITORIES: "",
        BITBUCKET_REPOSITORY_OWNERS: "",
      },
    });
    const response = await exchange(cloud, await jwt({}));
    expect(response.status).toBe(200);
    const { token } = await response.json();
    const row = await cloud.env.DB.prepare("SELECT owner FROM tokens WHERE hash = ?")
      .bind(await sha256(token))
      .first();
    expect(row.owner).toBe("user:alice");
  });
});

describe("read API", () => {
  test("an active session stops running when it ends or goes quiet", async () => {
    let now = Date.now();
    const cloud = createTestCloud({ now: () => now });
    const alice = await loginToken(cloud, "alice");
    const client = clientFor(cloud, alice);
    const running = async (id) =>
      (await (await get(cloud, "/sessions", alice)).json()).find((session) => session.id === id)
        ?.running;
    await client.push("s1", log(1));
    await client.push("s2", log(1, "s2"));
    expect(await running("s1")).toBe(true);

    await client.push("s1", log(1), { ended: true });
    expect(await running("s1")).toBe(false);

    now += 31 * 60 * 1000;
    expect(await running("s2")).toBe(false);
  });

  test("tells which device token pushed each session", async () => {
    const cloud = createTestCloud();
    const laptop = await loginToken(cloud, "alice");
    const desktop = await loginToken(cloud, "alice");
    await clientFor(cloud, laptop).push("s1", log(1));
    await clientFor(cloud, desktop).push("s2", log(1, "s2"));

    const tokens = await (await get(cloud, "/v1/tokens", laptop)).json();
    const [laptopId, desktopId] = tokens
      .toSorted((a, b) => a.device_id - b.device_id)
      .map((token) => token.id);
    const listed = await (await get(cloud, "/sessions", laptop)).json();
    const tokenOf = (id) => listed.find((session) => session.id === id).tokenId;
    expect(tokenOf("s1")).toBe(laptopId);
    expect(tokenOf("s2")).toBe(desktopId);
    expect(laptopId).not.toBe(desktopId);
  });

  test("lists, searches and isolates sessions per owner", async () => {
    const cloud = createTestCloud();
    const alice = await loginToken(cloud, "alice");
    const bob = await loginToken(cloud, "bob");
    await clientFor(cloud, alice).push("s1", log(1));
    await clientFor(cloud, alice).push("other", [{ ...header("other"), cwd: "/elsewhere" }]);
    await clientFor(cloud, bob).push("s1", [header(), entry(9)]);

    const listed = await (await get(cloud, "/sessions", alice)).json();
    expect(listed.map((session) => session.id).toSorted()).toEqual(["other", "s1"]);
    expect(listed.find((session) => session.id === "s1")).toMatchObject({
      cwd: "/project",
      timestamp: "2026-01-01T00:00:00.000Z",
      running: true,
      sequence: 2,
    });
    const found = await (await get(cloud, "/sessions?q=elsewhere", alice)).json();
    expect(found.map((session) => session.id)).toEqual(["other"]);

    const described = await (await get(cloud, "/sessions/s1", bob)).json();
    expect(described.entries).toEqual([header(), entry(9)]);
    expect(described.owner).toBe("user:bob");
    expect((await get(cloud, "/sessions/other", bob)).status).toBe(404);
    const write = await cloud.fetch(
      new Request(`${BASE}/sessions/s1/prompt`, {
        method: "POST",
        headers: { authorization: `Bearer ${alice}` },
      })
    );
    expect(write.status).toBe(405);
  });

  test("streams entries as server-sent events, live and from Last-Event-ID", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    const client = clientFor(cloud, token);
    await client.push("s1", log(1));
    const abort = new AbortController();
    const response = await cloud.fetch(
      new Request(`${BASE}/sessions/s1/events?token=${token}`, {
        headers: { "last-event-id": "0" },
        signal: abort.signal,
      })
    );
    expect(response.headers.get("content-type")).toStartWith("text/event-stream");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const readUntil = async (needle) => {
      while (!text.includes(needle)) {
        const { value } = await reader.read();
        text += decoder.decode(value);
      }
    };
    await readUntil("event: status");
    expect(text).not.toContain("id: 0\n");
    expect(text).toContain(`id: 1\nevent: entry\ndata: ${JSON.stringify(entry(0))}`);
    await client.push("s1", log(2));
    await readUntil("id: 2\n");
    expect(text).toContain(JSON.stringify(entry(1)));
    await client.push("s1", log(2), { ended: true });
    await readUntil('data: {"running":false}');
    abort.abort();
    await reader.cancel();
  });

  test("forwards pushed agent events to streams as agent events", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    const client = clientFor(cloud, token);
    await client.push("s1", log(1));
    const abort = new AbortController();
    const response = await cloud.fetch(
      new Request(`${BASE}/sessions/s1/events?token=${token}`, { signal: abort.signal })
    );
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const readUntil = async (needle) => {
      while (!text.includes(needle)) {
        const { value } = await reader.read();
        text += decoder.decode(value);
      }
    };
    await readUntil("event: status");
    const post = (body) =>
      cloud.fetch(
        new Request(`${BASE}/v1/sync/sessions/s1/agent-events`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        })
      );
    expect((await post({ events: [{}] })).status).toBe(400);
    const event = { type: "tool_execution_start", toolName: "bash" };
    expect((await post({ events: [event] })).status).toBe(200);
    await readUntil("event: agent");
    expect(text).toContain(`event: agent\ndata: ${JSON.stringify(event)}`);
    abort.abort();
    await reader.cancel();
  });
});

describe("prekey bundles", () => {
  const bundle = (oneTime = 2, extra = {}) => ({
    deviceId: "1",
    identityKey: "identity-pub",
    signedPrekey: { id: "1", key: "signed-pub", signature: "sig" },
    oneTimePrekeys: Array.from({ length: oneTime }, (_, n) => ({
      id: String(n + 1),
      key: `otk-${n + 1}`,
    })),
    ...extra,
  });
  const put = (cloud, token, path, body) =>
    cloud.fetch(
      new Request(`${BASE}${path}`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify(body),
      })
    );
  const publish = (cloud, token, body, user = "alice") =>
    put(cloud, token, `/v1/prekeys/${user}/devices/${body.deviceId}`, body);

  test("publishes the caller's device bundle, replacing the previous one", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    const response = await publish(cloud, token, bundle());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deviceId: "1", oneTimePrekeys: 2 });
    expect((await publish(cloud, token, { deviceId: "1" })).status).toBe(400);
    expect((await put(cloud, token, "/v1/prekeys/alice/devices/2", bundle())).status).toBe(400);
    expect((await publish(cloud, token, bundle(), "bob")).status).toBe(403);
    expect((await publish(cloud, undefined, bundle())).status).toBe(401);

    const replaced = bundle(0, { oneTimePrekeys: [{ id: "7", key: "otk-7" }] });
    expect(await (await publish(cloud, token, replaced)).json()).toEqual({
      deviceId: "1",
      oneTimePrekeys: 1,
    });
    const status = await get(cloud, "/v1/prekeys/alice/devices/1", token);
    expect(await status.json()).toEqual({ deviceId: "1", oneTimePrekeyIds: ["7"] });
  });

  test("reports a device's remaining one-time prekeys to its owner", async () => {
    const cloud = createTestCloud();
    const alice = await loginToken(cloud, "alice");
    expect((await get(cloud, "/v1/prekeys/alice/devices/1", alice)).status).toBe(404);
    await publish(cloud, alice, bundle(3));
    await get(cloud, "/v1/prekeys/alice", await loginToken(cloud, "bob"));
    const status = await get(cloud, "/v1/prekeys/alice/devices/1", alice);
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({ deviceId: "1", oneTimePrekeyIds: ["2", "3"] });
    const bob = await loginToken(cloud, "bob");
    expect((await get(cloud, "/v1/prekeys/alice/devices/1", bob)).status).toBe(403);
  });

  test("fetching consumes one one-time prekey until they run out", async () => {
    const cloud = createTestCloud();
    const kyberPrekey = { id: "9", key: "kyber-pub", signature: "kyber-sig" };
    await publish(
      cloud,
      await loginToken(cloud, "alice"),
      bundle(2, { registrationId: 4242, kyberPrekey })
    );
    const bob = await loginToken(cloud, "bob");
    const fetched = [];
    for (let n = 0; n < 3; n++) {
      const response = await get(cloud, "/v1/prekeys/alice", bob);
      expect(response.status).toBe(200);
      fetched.push(await response.json());
    }
    expect(fetched[0]).toEqual({
      userId: "alice",
      bundles: [
        {
          deviceId: "1",
          identityKey: "identity-pub",
          signedPrekey: { id: "1", key: "signed-pub", signature: "sig" },
          oneTimePrekey: { id: "1", key: "otk-1" },
          registrationId: 4242,
          kyberPrekey,
        },
      ],
    });
    expect(fetched[1].bundles[0].oneTimePrekey).toEqual({ id: "2", key: "otk-2" });
    expect(fetched[2].bundles[0]).not.toHaveProperty("oneTimePrekey");
    expect(fetched[2].bundles[0].kyberPrekey).toEqual(kyberPrekey);
    expect((await get(cloud, "/v1/prekeys/carol", bob)).status).toBe(404);
    expect((await get(cloud, "/v1/prekeys/alice")).status).toBe(401);
  });

  test("the sync client publishes, tops up and fetches bundles", async () => {
    const cloud = createTestCloud();
    const alice = clientFor(cloud, await loginToken(cloud, "alice"), { userId: "alice" });
    expect(await alice.prekeyStatus({ deviceId: "1" })).toBeUndefined();
    const { deviceId: _deviceId, ...rest } = bundle(2, { registrationId: 7 });
    expect(await alice.uploadPrekeys({ deviceId: "1", ...rest })).toEqual({
      deviceId: "1",
      oneTimePrekeys: 2,
    });
    expect(await alice.prekeyStatus({ deviceId: "1" })).toEqual({
      deviceId: "1",
      oneTimePrekeyIds: ["1", "2"],
    });
    const bob = clientFor(cloud, await loginToken(cloud, "bob"), { userId: "bob" });
    const [fetched] = await bob.fetchPrekeyBundles("alice");
    expect(fetched).toMatchObject({ deviceId: "1", registrationId: 7, oneTimePrekey: { id: "1" } });
    expect(await bob.fetchPrekeyBundles("carol")).toEqual([]);
  });
});

describe("access lists", () => {
  const send = (cloud, token, method, path, body) =>
    cloud.fetch(
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    );

  test("puts, lists and deletes ciphertext entries per snapshot", async () => {
    const cloud = createTestCloud();
    const client = clientFor(cloud, await loginToken(cloud, "alice"));
    expect(await client.listAccessEntries("snap1")).toEqual([]);
    expect(
      await client.putAccessEntry({ snapshotId: "snap1", recipientId: "alice", ciphertext: "c1" })
    ).toEqual({ snapshotId: "snap1", recipientId: "alice", ciphertext: "c1" });
    await client.putAccessEntry({ snapshotId: "snap1", groupId: "team", ciphertext: "c2" });
    await client.putAccessEntry({ snapshotId: "snap2", recipientId: "bob", ciphertext: "c3" });
    await client.putAccessEntry({ snapshotId: "snap1", recipientId: "alice", ciphertext: "c4" });
    expect(await client.listAccessEntries("snap1")).toEqual([
      { snapshotId: "snap1", recipientId: "alice", ciphertext: "c4" },
      { snapshotId: "snap1", groupId: "team", ciphertext: "c2" },
    ]);
    expect(await client.deleteAccessEntry({ snapshotId: "snap1", recipientId: "alice" })).toBe(
      true
    );
    expect(await client.deleteAccessEntry({ snapshotId: "snap1", recipientId: "alice" })).toBe(
      false
    );
    expect(await client.listAccessEntries("snap1")).toEqual([
      { snapshotId: "snap1", groupId: "team", ciphertext: "c2" },
    ]);
    expect(await client.listAccessEntries("snap2")).toHaveLength(1);
  });

  test("stores only the ciphertext, verbatim", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    const response = await send(cloud, token, "PUT", "/v1/sync/access/snap1/recipients/alice", {
      ciphertext: "opaque",
      key: "plaintext-key",
    });
    expect(await response.json()).toEqual({
      snapshotId: "snap1",
      recipientId: "alice",
      ciphertext: "opaque",
    });
    const stored = await get(cloud, "/v1/sync/access/snap1", token);
    expect(JSON.stringify(await stored.json())).not.toContain("plaintext");
  });

  test("keeps each owner's entries to themselves", async () => {
    const cloud = createTestCloud();
    const alice = clientFor(cloud, await loginToken(cloud, "alice"));
    const bob = clientFor(cloud, await loginToken(cloud, "bob"));
    await alice.putAccessEntry({ snapshotId: "snap1", recipientId: "alice", ciphertext: "a" });
    expect(await bob.listAccessEntries("snap1")).toEqual([]);
    expect(await bob.deleteAccessEntry({ snapshotId: "snap1", recipientId: "alice" })).toBe(false);
    // The browser, signed in as alice, reads what her devices published.
    const browser = await cloud.fetch(
      new Request(`${BASE}/v1/sync/access/snap1`, {
        headers: { cookie: await userCookie("alice") },
      })
    );
    expect((await browser.json()).entries).toEqual([
      { snapshotId: "snap1", recipientId: "alice", ciphertext: "a" },
    ]);
  });

  test("rejects invalid entries", async () => {
    const cloud = createTestCloud();
    const token = await loginToken(cloud, "alice");
    const bad = await send(cloud, token, "PUT", "/v1/sync/access/snap1/groups/g", {
      ciphertext: 42,
    });
    expect(bad.status).toBe(400);
    expect((await get(cloud, "/v1/sync/access/snap1/users/g", token)).status).toBe(404);
    expect((await send(cloud, token, "POST", "/v1/sync/access/snap1")).status).toBe(405);
  });

  test("requires a token", async () => {
    const cloud = createTestCloud();
    expect((await get(cloud, "/v1/sync/access/snap1")).status).toBe(401);
  });
});
