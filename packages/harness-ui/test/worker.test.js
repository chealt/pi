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
  if (url.pathname === "/v1/auth/handoff") {
    const { code } = await request.json();
    return code === "good"
      ? Response.json({ session: "signed-alice", maxAge: 60 })
      : Response.json({ error: "Unknown or expired sign-in code" }, { status: 400 });
  }
  if (request.headers.get("cookie") !== SESSION) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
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
    expect(await response.text()).toContain('href="/sessions/s1"');
    expect(seen.length).toBeGreaterThan(0);
    for (const request of seen) {
      expect(request.url.startsWith("https://chealt-harness-cloud.test/")).toBe(true);
      // Only harness-cloud's session cookie goes upstream, never a shared token.
      expect(request.cookie).toBe(SESSION);
      expect(request.authorization).toBeNull();
    }
  });

  test("sends a user who is not signed in to sign in", async () => {
    const response = await get("/sessions/s1?x=1");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      `/auth/login?return=${encodeURIComponent("/sessions/s1?x=1")}`
    );
  });

  test("signs in on harness-cloud and takes the session over with a code", async () => {
    const login = await get("/auth/login?return=%2Fsessions%2Fs1");
    expect(login.status).toBe(302);
    const target = new URL(login.headers.get("location"));
    expect(`${target.origin}${target.pathname}`).toBe(
      "https://chealt-harness-cloud.test/auth/github/login"
    );
    const back = new URL(target.searchParams.get("return"));
    expect(`${back.origin}${back.pathname}`).toBe(`${UI}/auth/handoff`);
    expect(back.searchParams.get("return")).toBe("/sessions/s1");

    back.searchParams.set("code", "good");
    const handoff = await get(back.pathname + back.search);
    expect(handoff.status).toBe(302);
    expect(handoff.headers.get("location")).toBe("/sessions/s1");
    const cookie = handoff.headers.get("set-cookie");
    expect(cookie).toContain(SESSION);
    expect(cookie).toContain("HttpOnly");
    expect((await get("/sessions/s1", { cookie: SESSION })).status).toBe(200);

    expect((await get("/auth/handoff?code=bad")).status).toBe(400);
    const offsite = await get("/auth/handoff?code=good&return=%2F%2Fevil.test");
    expect(offsite.headers.get("location")).toBe("/");
  });

  test("signs out", async () => {
    const response = await fetch(`${UI}/auth/logout`, {
      method: "POST",
      headers: { cookie: SESSION, origin: UI },
      redirect: "manual",
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("set-cookie")).toMatch(
      /^chealt_session=deleted;.*Expires=Thu, 01 Jan 1970/
    );
  });

  test("proxies the API as the signed-in user", async () => {
    const response = await get("/api/sessions", { cookie: SESSION });
    expect(response.status).toBe(200);
    expect((await response.json())[0].id).toBe("s1");
    expect((await get("/api/sessions")).status).toBe(401);
  });
});
