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
/** The last tracker saved, and whether reading the saved ones fails. */
let savedTracker;
let trackersFail = false;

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
  if (url.pathname === "/v1/accounts/email") {
    const { email } = await request.json();
    return email.includes("@")
      ? Response.json({ sent: true, email }, { status: 202 })
      : Response.json({ error: "Enter a valid email address" }, { status: 400 });
  }
  if (request.headers.get("cookie") !== SESSION) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (url.pathname === "/v1/issue-sources/credentials") {
    return trackersFail
      ? Response.json({ error: "database unavailable" }, { status: 500 })
      : Response.json([]);
  }
  if (url.pathname === "/v1/issue-sources") {
    return Response.json([
      { source: "github", config: { repositories: "chealt/pi" }, hasSecret: true },
    ]);
  }
  if (url.pathname === "/v1/issue-sources/github/connect") {
    return Response.json(
      request.method === "POST"
        ? { url: "https://github.com/login/oauth/authorize?state=s" }
        : { available: true, installUrl: "https://github.com/apps/harness/installations/new" }
    );
  }
  if (url.pathname === "/v1/issue-sources/github/callback") {
    const { code, state } = await request.json();
    if (state !== "s") {
      return Response.json({ error: "Connecting GitHub expired; try again" }, { status: 400 });
    }
    return Response.json(
      code === "new" ? { installUrl: "https://github.com/apps/harness/installations/new" } : {}
    );
  }
  if (url.pathname === "/v1/issue-sources/linear") {
    const { config, secret } = await request.json();
    savedTracker = { method: request.method, config, secret };
    return Response.json({ source: "linear", config, hasSecret: true });
  }
  if (url.pathname === "/v1/accounts/me") {
    return Response.json({
      username: "alice",
      email: "alice@example.com",
      owner: "user:alice",
      passkeys: [],
    });
  }
  if (url.pathname === "/v1/auth/device/approve") {
    const { userCode } = await request.json();
    return userCode === "ABCD-EFGH"
      ? Response.json({ approved: true })
      : Response.json({ error: "Unknown or expired code" }, { status: 404 });
  }
  if (url.pathname === "/v1/tokens" && url.searchParams.get("kind") === "sync") {
    return Response.json([
      {
        id: "t9",
        kind: "sync",
        label: "GitHub Actions",
        created_at: 1767225600000,
        last_seen_at: null,
        revoked_at: null,
      },
    ]);
  }
  if (url.pathname === "/v1/tokens" && request.method === "POST") {
    const { label } = await request.json();
    return label
      ? Response.json({ id: "t10", token: "chs_secret", label }, { status: 201 })
      : Response.json({ error: "Name the token" }, { status: 400 });
  }
  if (url.pathname === "/v1/tokens/t9" && request.method === "DELETE") {
    return Response.json({ id: "t9", revoked: true });
  }
  if (url.pathname === "/v1/tokens/t1" && request.method === "PATCH") {
    const { label } = await request.json();
    seen.at(-1).body = { label };
    return label.trim()
      ? Response.json({ id: "t1", label: label.trim() })
      : Response.json({ error: "Name the device" }, { status: 400 });
  }
  if (url.pathname === "/v1/tokens") {
    return Response.json([
      {
        id: "t1",
        label: "Laptop",
        device_id: 1,
        created_at: 1767225600000,
        last_seen_at: 1767225600000,
        revoked_at: null,
        running_sessions: 1,
        syncing: true,
      },
    ]);
  }
  // The session page's Continue control asks for the runners and jobs.
  if (url.pathname === "/v1/runners" && request.method === "GET") {
    return Response.json([]);
  }
  if (url.pathname === "/v1/runners/github/callback") {
    const { state } = await request.json();
    return state === "s"
      ? Response.json({})
      : Response.json({ error: "Connecting GitHub expired; try again" }, { status: 400 });
  }
  if (url.pathname === "/v1/jobs" && request.method === "GET") {
    return Response.json([]);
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

// Starting workerd can take longer than the default 5 s on a loaded CI
// runner; the tests themselves are fast.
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
      r2Buckets: ["REPORTS"],
      // Static assets are not under test: an empty ASSETS binding.
      serviceBindings: {
        HARNESS: harnessCloud,
        ASSETS: () => new Response("Not found", { status: 404 }),
      },
    })
  );
  UI = String(await mf.ready).replace(/\/$/, "");
  const reports = await mf.getR2Bucket("REPORTS");
  await reports.put("reports/123-1/index.html", "<h1>Report</h1>", {
    httpMetadata: { contentType: "text/html" },
  });
  await reports.put("reports/123-1/data/shot.png", "png");
  await reports.put("reports/123-1/ui/visual--list-diff.png", "diff");
  await reports.put("reports/123-1/ui/evil.png", "<script>alert(1)</script>", {
    httpMetadata: { contentType: "text/html" },
  });
  await reports.put("secret", "nope");
}, 30_000);

afterAll(async () => {
  await mf?.dispose();
});

const get = (path, headers = {}) => fetch(`${UI}${path}`, { headers, redirect: "manual" });

describe("the harness-ui Worker", () => {
  test("renders sessions from harness-cloud as the signed-in user", async () => {
    seen.length = 0;
    const response = await get("/sessions/s1", { cookie: `other=x; ${SESSION}` });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('data-session-id="s1"');
    expect(seen.length).toBeGreaterThan(0);
    for (const request of seen) {
      expect(request.url.startsWith("https://chealt-harness-cloud.test/")).toBe(true);
      // Only harness-cloud's session cookie goes upstream, never a shared token.
      expect(request.cookie).toBe(SESSION);
      expect(request.authorization).toBeNull();
    }
  });

  test("filters the session list by device on the Worker", async () => {
    const home = await get("/", { cookie: SESSION });
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("Needs attention");
    const page = await get("/sessions?device=t1", { cookie: SESSION });
    expect(page.status).toBe(200);
    const text = await page.text();
    expect(text).toMatch(/<select [^>]*name="device"[ >]/);
    expect(text).toMatch(/<option value="t1" selected/);
    // The fake session has no device: the laptop filter doesn't show it.
    expect(text).toContain("No sessions match these filters.");
    expect(text).not.toContain('href="/sessions/s1"');
  });

  test("lists the related origins for passkeys, without signing in", async () => {
    const response = await get("/.well-known/webauthn");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ origins: ["https://app.harness.chealt.com"] });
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
  });

  test.each(["/\\evil.example", "//evil.example", "/\n/evil.example"])(
    "does not send %p off-site",
    async (value) => {
      const html = await (await get(`/login?return=${encodeURIComponent(value)}`)).text();
      expect(html).toContain('data-return="/"');
    }
  );

  test("keeps a safe return path", async () => {
    const safe = await (await get("/login?return=%2Fsessions%2Fs1%3Fx%3D1")).text();
    expect(safe).toContain('data-return="/sessions/s1?x=1"');
  });

  test("registers with a confirmed email", async () => {
    const start = await (await get("/register")).text();
    expect(start).toContain('name="email"');
    expect(start).not.toContain('data-passkey="register"');
    const send = (email) =>
      fetch(`${UI}/register`, {
        method: "POST",
        headers: { origin: UI },
        body: new URLSearchParams({ email }),
      });
    const sent = await (await send("bob@example.com")).text();
    expect(sent).toContain("<strong>bob@example.com</strong>");
    expect(sent).toContain("confirmation link is on its way");
    expect(await (await send("nope")).text()).toContain("Enter a valid email address");

    const confirmed = await (await get("/register?verify=tok1")).text();
    expect(confirmed).toContain('data-passkey="register"');
    expect(confirmed).toContain('name="verify" value="tok1"');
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
    const text = await page.text();
    expect(text).toContain('value="ABCD-EFGH"');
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

  test("lists the signed-in user's devices with their activity", async () => {
    const page = await get("/devices", { cookie: SESSION });
    expect(page.status).toBe(200);
    const text = await page.text();
    expect(text).toContain("Laptop");
    expect(text).toContain("Device 1");
    expect(text).toContain("Running 1 session");
    expect(text).toContain("last synced");
  });

  test("renames a device with its form", async () => {
    seen.length = 0;
    const post = (fields) =>
      fetch(`${UI}/devices`, {
        method: "POST",
        headers: { cookie: SESSION, origin: UI },
        body: new URLSearchParams(fields),
      });
    const renamed = await post({ id: "t1", label: " Workstation " });
    expect(renamed.status).toBe(200);
    const patch = seen.find((call) => call.method === "PATCH");
    expect(patch.url).toEndWith("/v1/tokens/t1");
    expect(patch.body).toEqual({ label: " Workstation " });
    const empty = await post({ id: "t1", label: " " });
    expect(empty.status).toBe(400);
    expect(await empty.text()).toContain("Name the device");
  });

  test("creates, lists and revokes sync tokens", async () => {
    const page = await (await get("/tokens", { cookie: SESSION })).text();
    expect(page).toContain("GitHub Actions");
    expect(page).toContain("CHEALT_SYNC_TOKEN");
    const post = (fields) =>
      fetch(`${UI}/tokens`, {
        method: "POST",
        headers: { cookie: SESSION, origin: UI },
        body: new URLSearchParams(fields),
      });
    const created = await (await post({ label: "CI" })).text();
    expect(created).toContain("chs_secret");
    expect(created).toContain("not shown again");
    expect((await post({ label: "" })).status).toBe(400);
    expect((await post({ intent: "revoke", id: "t9" })).status).toBe(200);
    expect(
      seen.some((call) => call.method === "DELETE" && call.url.endsWith("/v1/tokens/t9"))
    ).toBe(true);
    expect((await get("/tokens")).headers.get("location")).toStartWith("/login");
  });

  test("shows the account without invites, and signs out", async () => {
    const account = await (await get("/account", { cookie: SESSION })).text();
    expect(account).toContain("alice@example.com");
    expect(account).not.toContain("invite");
    const out = await fetch(`${UI}/auth/logout`, {
      method: "POST",
      headers: { cookie: SESSION, origin: UI },
      redirect: "manual",
    });
    expect(out.status).toBe(303);
    expect(out.headers.get("set-cookie")).toMatch(/^chealt_session=deleted;/);
  });

  test("serves CI's Playwright reports to signed-in users only", async () => {
    const signedIn = { cookie: SESSION };
    const index = await get("/reports/123-1/", signedIn);
    expect(index.status).toBe(200);
    expect(index.headers.get("content-type")).toBe("text/html");
    expect(await index.text()).toBe("<h1>Report</h1>");

    const png = await get("/reports/123-1/data/shot.png", signedIn);
    expect(png.status).toBe(200);
    expect(png.headers.get("content-type")).toBe("image/png");

    // Its files are relative to the folder, so the folder needs the slash.
    const bare = await get("/reports/123-1", signedIn);
    expect(bare.status).toBe(301);
    expect(bare.headers.get("location")).toBe("/reports/123-1/");

    expect((await get("/reports/123-1/missing.html", signedIn)).status).toBe(404);
    expect((await get("/reports/123-1/%2E%2E/%2E%2E/secret", signedIn)).status).toBe(404);
    expect((await get("/reports/latest/", signedIn)).status).toBe(404);

    const anonymous = await get("/reports/123-1/");
    expect(anonymous.status).toBe(302);
    expect(anonymous.headers.get("location")).toBe(
      `/login?return=${encodeURIComponent("/reports/123-1/")}`
    );
  });

  test("serves a report's ui/ images to everyone, for the visual review comment", async () => {
    const image = await get("/reports/123-1/ui/visual--list-diff.png");
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(image.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await image.text()).toBe("diff");
    // A ui/ file's key, not its metadata, decides its type.
    const evil = await get("/reports/123-1/ui/evil.png");
    expect(evil.headers.get("content-type")).toBe("image/png");
    expect(await evil.text()).toBe("<script>alert(1)</script>");
    expect((await get("/reports/123-1/ui/missing.png")).status).toBe(404);
    // Only the ui/ folder's images: the rest of the report needs signing in.
    expect((await get("/reports/123-1/data/shot.png")).status).toBe(302);
  });

  test("saves the signed-in user's issue tracker without rendering its token", async () => {
    const headers = { cookie: SESSION, origin: UI };
    const page = await (await mf.dispatchFetch(`${UI}/settings`, { headers })).text();
    expect(page).toContain("Connected with your token.");
    const saved = await mf.dispatchFetch(`${UI}/settings`, {
      method: "POST",
      redirect: "manual",
      headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        intent: "save-tracker",
        source: "linear",
        team: "ENG",
        project: "",
        secret: "lin_secret",
      }).toString(),
    });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("location")).toBe("/settings?saved=linear#issue-trackers");
    expect(savedTracker).toEqual({
      method: "PUT",
      config: { team: "ENG", project: "" },
      secret: "lin_secret",
    });
    const signedOut = await (await mf.dispatchFetch(`${UI}/settings`)).text();
    expect(signedOut).toContain("Sign in to connect your issue trackers");
  });

  test("connects GitHub through harness-cloud's GitHub App", async () => {
    const locationOf = async (path, init) => {
      const response = await mf.dispatchFetch(`${UI}${path}`, {
        redirect: "manual",
        headers: { cookie: SESSION, origin: UI },
        ...init,
      });
      return response.headers.get("location");
    };
    const start = {
      method: "POST",
      headers: {
        cookie: SESSION,
        origin: UI,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "intent=connect-github",
    };
    expect(await locationOf("/settings", start)).toBe(
      "https://github.com/login/oauth/authorize?state=s"
    );
    const callback = "/auth/github/callback";
    expect(await locationOf(`${callback}?code=known&state=s`)).toBe(
      "/settings?connected=github#issue-trackers"
    );
    expect(await locationOf(`${callback}?code=new&state=s`)).toBe(
      "https://github.com/apps/harness/installations/new"
    );
    expect(await locationOf(`${callback}?code=known&state=forged`)).toBe(
      "/settings?github=expired#issue-trackers"
    );
    expect(await locationOf(`${callback}?error=access_denied`)).toBe(
      "/settings?github=cancelled#issue-trackers"
    );
    // Signed out meanwhile: sign in, then finish.
    expect(await locationOf(`${callback}?code=known&state=s`, { headers: {} })).toBe(
      `/login?return=${encodeURIComponent(`${callback}?code=known&state=s`)}`
    );
    // The runners' own app returns to the runners page.
    const runners = "/auth/github/runners/callback";
    expect(await locationOf(`${runners}?code=known&state=s`)).toBe("/runners?connected=github");
    expect(await locationOf(`${runners}?code=known&state=forged`)).toBe("/runners?github=expired");
  });

  test("never proxies the saved tracker tokens to the browser", async () => {
    const before = seen.length;
    for (const path of [
      "/api/v1/issue-sources/credentials",
      "/api/v1/issue-sources/cred%65ntials",
      "/api/v1/%69ssue-sources/credentials",
      "/api/v1/./issue-sources/credentials",
      "/api/v1/issue-sources/",
      "/api/v1/issue-sources/github",
    ]) {
      const response = await mf.dispatchFetch(`${UI}${path}`, {
        headers: { cookie: SESSION },
      });
      expect(response.status).toBe(404);
      await response.text();
    }
    expect(seen.slice(before).filter(({ url }) => url.includes("issue-sources"))).toEqual([]);
  });

  test("fails rather than showing other trackers when the saved ones can't be read", async () => {
    trackersFail = true;
    try {
      const response = await mf.dispatchFetch(`${UI}/issues`, { headers: { cookie: SESSION } });
      expect(response.status).toBe(500);
      await response.text();
    } finally {
      trackersFail = false;
    }
    const response = await mf.dispatchFetch(`${UI}/issues`, { headers: { cookie: SESSION } });
    expect(await response.text()).toContain('href="/settings#issue-trackers"');
  });

  test("proxies the API as the signed-in user", async () => {
    const response = await get("/api/sessions", { cookie: SESSION });
    expect(response.status).toBe(200);
    expect((await response.json())[0].id).toBe("s1");
    expect((await get("/api/sessions")).status).toBe(401);
  });
});
