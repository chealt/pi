import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

// Runs the Worker build (`bun run build:cloudflare`) in workerd, with a fake
// harness-cloud behind the HARNESS service binding that records requests.

const OUTPUT = join(import.meta.dir, "../.cloudflare/output/v1/workers/default");
const SESSION = "chealt_session=signed-alice";
let mf;
/** The UI Worker's origin, where Miniflare serves it. */
let UI;

const modulesIn = (dir) =>
  readdirSync(join(OUTPUT, "bundle", dir), { recursive: true })
    .filter((name) => String(name).endsWith(".mjs"))
    .map((name) => join(dir, String(name)));
const seen = [];

/** A fake harness-cloud: signed-in sessions see alice's session. */
const harnessCloud = async (request) => {
  const url = new URL(request.url);
  seen.push({
    method: request.method,
    url: request.url,
    cookie: request.headers.get("cookie"),
    authorization: request.headers.get("authorization"),
  });
  if (url.pathname === "/v1/accounts/login/options") {
    return Response.json({ challengeId: "c1", options: { challenge: "x", rpId: "ui" } });
  }
  if (url.pathname === "/v1/accounts/login/verify") {
    const { challengeId } = await request.json();
    return challengeId === "c1"
      ? Response.json({ username: "alice", session: "signed-alice", maxAge: 60 })
      : Response.json({ error: "The passkey request expired; try again" }, { status: 400 });
  }
  if (request.headers.get("cookie") !== SESSION) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (url.pathname === "/v1/accounts/me") {
    return Response.json({ username: "alice", owner: "user:alice", passkeys: [] });
  }
  if (url.pathname === "/v1/auth/device/approve") {
    const { userCode } = await request.json();
    return userCode === "ABCD-EFGH"
      ? Response.json({ approved: true })
      : Response.json({ error: "Unknown or expired code" }, { status: 404 });
  }
  if (url.pathname === "/v1/invites") {
    return Response.json({ code: "inv1", expiresAt: "2026-12-19T00:00:00Z" }, { status: 201 });
  }
  if (url.pathname === "/sessions") {
    return Response.json([{ id: "s1", timestamp: "2026-12-12T00:00:00Z", running: false }]);
  }
  if (url.pathname === "/sessions/s1") {
    return Response.json({
      id: "s1",
      cwd: "/",
      config: {},
      running: false,
      needsResume: false,
      entries: [],
    });
  }
  return Response.json({ error: "method not allowed" }, { status: 405 });
};

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      // Every module of the bundle, entry first: chunks are imported lazily.
      modules: ["entry.mjs", "virtual_astro_middleware.mjs", ...modulesIn("chunks")].map(
        (path) => ({ type: "ESModule", path: join(OUTPUT, "bundle", path) })
      ),
      modulesRoot: join(OUTPUT, "bundle"),
      compatibilityDate: "2026-05-01",
      bindings: { HARNESS_URL: "https://chealt-harness-cloud.test" },
      // Static assets are not under test: an empty ASSETS binding.
      serviceBindings: {
        HARNESS: harnessCloud,
        ASSETS: () => new Response("Not found", { status: 404 }),
      },
    })
  );
  UI = String(await mf.ready).replace(/\/$/, "");
});

afterAll(async () => {
  await mf?.dispose();
});

const get = (path, headers = {}) => fetch(`${UI}${path}`, { headers, redirect: "manual" });

describe("the harness-ui Worker", () => {
  test("renders sessions from harness-cloud as the signed-in user", async () => {
    seen.length = 0;
    const response = await get("/sessions/s1", { cookie: `other=x; ${SESSION}` });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain('href="/sessions/s1"');
    expect(page).toContain('data-signed-in="true"');
    expect(page).toContain("Signed in as");
    expect(seen.length).toBeGreaterThan(0);
    for (const request of seen) {
      expect(request.url.startsWith("https://chealt-harness-cloud.test/")).toBe(true);
      // Only harness-cloud's session cookie goes upstream, never a shared token.
      expect(request.cookie).toBe(SESSION);
      expect(request.authorization).toBeNull();
    }
  });

  test("sends a user who is not signed in to sign in with a passkey", async () => {
    const response = await get("/sessions/s1?x=1");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      `/login?return=${encodeURIComponent("/sessions/s1?x=1")}`
    );
    const login = await get("/login?return=%2Fsessions%2Fs1");
    expect(login.status).toBe(200);
    const html = await login.text();
    expect(html).toContain('data-passkey="login"');
    expect(html).toContain('data-return="/sessions/s1"');
    expect(html).toContain('data-signed-in="false"');
    expect((await get("/register?invite=inv1")).status).toBe(200);
  });

  test("relays passkey ceremonies and keeps the session in a cookie", async () => {
    const post = (step, body) =>
      fetch(`${UI}/auth/passkey/${step}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const options = await post("login/options", {});
    expect(await options.json()).toMatchObject({ challengeId: "c1" });

    const verified = await post("login/verify", { challengeId: "c1", response: {} });
    expect(verified.status).toBe(200);
    expect(await verified.json()).toEqual({ username: "alice" });
    const cookie = verified.headers.get("set-cookie");
    expect(cookie).toContain(SESSION);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");

    const expired = await post("login/verify", { challengeId: "old", response: {} });
    expect(expired.status).toBe(400);
    expect(expired.headers.get("set-cookie")).toBeNull();
    expect((await post("anything/else", {})).status).toBe(404);
  });

  test("approves a terminal login for the signed-in user", async () => {
    const page = await get("/device?code=ABCD-EFGH", { cookie: SESSION });
    expect(await page.text()).toContain('value="ABCD-EFGH"');
    const approve = (code) =>
      fetch(`${UI}/device`, {
        method: "POST",
        headers: { cookie: SESSION, origin: UI },
        body: new URLSearchParams({ code }),
      });
    expect(await (await approve("ABCD-EFGH")).text()).toContain("Approved");
    const wrong = await approve("NOPE");
    expect(wrong.status).toBe(404);
    expect(await wrong.text()).toContain("Unknown or expired code");
    expect((await get("/device?code=ABCD-EFGH")).headers.get("location")).toStartWith("/login");
  });

  test("creates invite links and signs out", async () => {
    const account = await fetch(`${UI}/account`, {
      method: "POST",
      headers: { cookie: SESSION, origin: UI },
    });
    expect(await account.text()).toContain(`${UI}/register?invite=inv1`);
    const out = await fetch(`${UI}/auth/logout`, {
      method: "POST",
      headers: { cookie: SESSION, origin: UI },
      redirect: "manual",
    });
    expect(out.status).toBe(303);
    expect(out.headers.get("set-cookie")).toMatch(/^chealt_session=deleted;/);
  });

  test("proxies the API as the signed-in user", async () => {
    const response = await get("/api/sessions", { cookie: SESSION });
    expect(response.status).toBe(200);
    expect((await response.json())[0].id).toBe("s1");
    expect((await get("/api/sessions")).status).toBe(401);
  });
});
