import { Database } from "bun:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { AccountObject, SessionObject, createCloudHandler } from "@chealt/harness-cloud";
import { createSyncClient } from "@chealt/harness-sync";

// A real harness-cloud for the end-to-end tests' runners, presence, jobs
// and continuations (the /v1 API), in process: its handler on in-memory
// SQLite (D1) and Durable Objects, with a clock the fixture sets, a fake
// passkey and a captured confirmation email. Ada signs up and logs in her
// devices through the same flows as a person and the CLI, and the devices'
// daemons report presence, so availability and its reasons are
// harness-cloud's own.

const BASE = "https://cloud.e2e";
const UI_ORIGIN = "http://localhost:4322";

/** `ctx.storage.sql` of a Durable Object, on an in-memory SQLite database. */
const sqlStorage = () => {
  const db = new Database(":memory:");
  return {
    exec: (query, ...params) => {
      const rows = db.query(query).all(...params);
      return {
        toArray: () => rows,
        one: () => {
          if (rows.length !== 1) {
            throw new Error(`expected one row, got ${rows.length}`);
          }
          return rows[0];
        },
      };
    },
  };
};

/** A D1 binding on an in-memory SQLite database with harness-cloud's migrations. */
const d1 = () => {
  const db = new Database(":memory:");
  const dir = new URL("../migrations/", import.meta.resolve("@chealt/harness-cloud"));
  for (const file of readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(new URL(file, dir), "utf8"));
  }
  const statement = (query, params = []) => ({
    query,
    params,
    bind: (...values) => statement(query, values),
    first: async () => db.query(query).get(...params) ?? null,
    all: async () => ({ results: db.query(query).all(...params) }),
    run: async () => ({ meta: { changes: db.query(query).run(...params).changes } }),
  });
  const batch = async (statements) =>
    db.transaction(() => statements.map(({ query, params }) => db.query(query).all(...params)))();
  return { prepare: (query) => statement(query), batch };
};

/** A Durable Object namespace keeping one `create()` object per name. */
const objects = (create) => {
  const byName = new Map();
  return {
    idFromName: (name) => name,
    get: (name) => {
      if (!byName.has(name)) {
        byName.set(name, create());
      }
      const object = byName.get(name);
      return { fetch: (request) => object.fetch(request) };
    },
  };
};

/** Passkeys that always verify: the e2e user has no authenticator. */
const fakeWebauthn = () => {
  let counter = 0;
  const challenge = () => `challenge-${(counter += 1)}`;
  return {
    generateRegistrationOptions: async (options) => ({
      challenge: challenge(),
      rp: { id: options.rpID },
      user: { name: options.userName },
    }),
    verifyRegistrationResponse: async ({ response, expectedChallenge }) =>
      response.challenge === expectedChallenge
        ? {
            verified: true,
            registrationInfo: {
              credential: { id: response.id, publicKey: new Uint8Array([1, 2, 3]), counter: 0 },
            },
          }
        : { verified: false },
  };
};

/**
 * GitHub's answers about the connected app: the authorization's token is the
 * mock GitHub's (harness.js), and the app is installed from the second time
 * Ada authorizes it, after she picked repositories.
 */
const fakeGithub = () => {
  let authorized = 0;
  return async (url) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/login/oauth/access_token")) {
      authorized += 1;
      return Response.json({ access_token: "github-e2e" });
    }
    if (pathname === "/user/installations") {
      // `total_count` only decides whether connecting goes on to install the app.
      return Response.json({ total_count: authorized > 1 ? 1 : 0, installations: [{ id: 1 }] });
    }
    if (pathname === "/user/installations/1/repositories") {
      return Response.json({
        repositories: [
          {
            full_name: "chealt/pi",
            pushed_at: "2026-01-04T08:00:00Z",
            permissions: { push: true },
          },
          {
            full_name: "chealt/docs",
            pushed_at: "2026-01-03T08:00:00Z",
            permissions: { push: true },
          },
        ],
      });
    }
    return new Response(null, { status: 204 });
  };
};

/** On the connection, chealt/docs has no workflow yet: its setup adds one. */
const fakeVerify = async ({ config, secret }) => {
  if (secret === "github-e2e" && config.repository === "chealt/docs") {
    throw Object.assign(new Error("not found"), { status: 404 });
  }
};

/**
 * Ada's harness-cloud at `now` (the fixture's clock), with her runners:
 * "Work laptop" online, "Home desktop" whose daemon stopped, "Build box"
 * online (runners.spec.js lets its heartbeat lapse), a GitHub Actions
 * "CI runner" and a hosted Cloudflare "Hosted Worker". `sessions` (`{ id,
 * entries }`) are pushed by the laptop, so they continue there.
 */
const createE2eCloud = async ({ now, setNow, githubUrl, sessions = [] }) => {
  const sent = [];
  const handler = createCloudHandler(
    {
      DB: d1(),
      SESSIONS: objects(() => new SessionObject({ storage: { sql: sqlStorage() } }, {})),
      ACCOUNTS: objects(() => new AccountObject()),
      SESSION_SECRET: "e2e-secret",
      UI_ORIGIN,
      GITHUB_APP_CLIENT_ID: "e2e-client",
      GITHUB_APP_SLUG: "harness-e2e",
      GITHUB_APP_CLIENT_SECRET: "e2e-client-secret",
      GITHUB_RUNNER_APP_CLIENT_ID: "e2e-runner-client",
      GITHUB_RUNNER_APP_SLUG: "harness-runner-e2e",
      GITHUB_RUNNER_APP_CLIENT_SECRET: "e2e-runner-secret",
    },
    {
      now,
      webauthn: fakeWebauthn(),
      sendEmail: async (message) => sent.push(message),
      fetch: fakeGithub(),
      verifiers: { github: fakeVerify },
      repositorySetup: {
        openPullRequest: async ({ config }) => `https://github.com/${config.repository}/pull/7`,
        storeSecret: async () => {},
      },
      githubUrl,
    }
  );
  const call = async (path, { method = "GET", body, headers = {} } = {}) => {
    const response = await handler(
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          ...headers,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(`${method} ${path}: ${response.status} ${data.error ?? ""}`);
    }
    return data;
  };

  // Ada signs up: the confirmation link, then a passkey.
  await call("/v1/accounts/email", { method: "POST", body: { email: "ada@example.com" } });
  const verify = new URL(sent.at(-1).text.match(/https?:\/\/\S+/)[0]).searchParams.get("verify");
  const options = await call("/v1/accounts/register/options", {
    method: "POST",
    body: { username: "ada", verify },
  });
  const { session } = await call("/v1/accounts/register/verify", {
    method: "POST",
    body: {
      challengeId: options.challengeId,
      response: { id: "ada-passkey", challenge: options.options.challenge },
    },
  });
  const cookie = `chealt_session=${session}`;
  const asAda = { cookie };

  // Her devices log in with the CLI's device code, approved by her.
  const login = async (label) => {
    const started = await call("/v1/auth/device", { method: "POST", body: { label } });
    await call("/v1/auth/device/approve", {
      method: "POST",
      body: { userCode: started.userCode },
      headers: asAda,
    });
    const { token, tokenId } = await call("/v1/auth/device/token", {
      method: "POST",
      body: { deviceCode: started.deviceCode },
    });
    return { token, tokenId };
  };
  const devices = {
    "ada-laptop": { label: "Work laptop", ...(await login("Work laptop")) },
    "ada-desktop": { label: "Home desktop", ...(await login("Home desktop")) },
    "build-box": { label: "Build box", ...(await login("Build box")) },
  };
  for (const { label, tokenId } of Object.values(devices)) {
    await call("/v1/runners", {
      method: "POST",
      body: { kind: "device", label, config: { tokenId } },
      headers: asAda,
    });
  }
  await call("/v1/runners", {
    method: "POST",
    body: {
      kind: "github",
      label: "CI runner",
      config: { repository: "chealt/pi", workflow: "harness-runner.yml" },
      secret: "github-e2e",
    },
    headers: asAda,
  });
  await call("/v1/runners", {
    method: "POST",
    body: {
      kind: "cloudflare",
      label: "Hosted Worker",
      config: { url: "https://worker.example.dev" },
      secret: "worker-e2e",
    },
    headers: asAda,
  });

  /** `chealt-harness daemon`'s report from device `host`, as of `at` (ms). */
  const report = async (host, { at = now(), state } = {}) => {
    const current = now();
    setNow(at);
    try {
      await call("/v1/presence", {
        method: "POST",
        body: {
          host,
          repositories: sessions.map((listed) => ({ path: listed.cwd })),
          ...(state === undefined ? {} : { state }),
        },
        headers: { authorization: `Bearer ${devices[host].token}` },
      });
    } finally {
      setNow(current);
    }
  };
  // The desktop's daemon stopped the evening before; the others are online.
  await report("ada-desktop", { at: Date.parse("2026-01-03T18:00:00Z") });
  await report("ada-desktop", { at: Date.parse("2026-01-03T18:00:00Z"), state: "stopped" });
  await report("ada-laptop");
  await report("build-box");

  // The laptop pushed the sessions, so they continue there.
  const laptopSync = createSyncClient({
    url: BASE,
    token: devices["ada-laptop"].token,
    origin: { runtime: "local", host: "ada-laptop" },
    fetch: (url, init) => handler(new Request(url, init)),
  });
  for (const { id, entries } of sessions) {
    await laptopSync.push(id, entries);
  }

  return {
    /** The token id of the device that pushed the sessions. */
    laptopTokenId: devices["ada-laptop"].tokenId,
    /**
     * harness-ui's request for harness-cloud's API (`/v1/...`) as Ada: the
     * fixture's harness token stands in for her session cookie.
     */
    fetch: (request) => {
      const url = new URL(request.url);
      const headers = new Headers(request.headers);
      headers.delete("authorization");
      headers.set("cookie", cookie);
      return handler(
        new Request(`${BASE}${url.pathname}${url.search}`, {
          method: request.method,
          headers,
          body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
          duplex: "half",
        })
      );
    },
    /**
     * A device's daemon reports now (`heartbeat`), or its last report was
     * longer ago than harness-cloud's presence TTL (`lapse`): its heartbeat
     * stopped while the clock moved on. Only that device's presence moves,
     * so tests running beside it see the same clock.
     */
    heartbeat: (host) => report(host),
    lapse: (host) => report(host, { at: now() - 46_000 }),
    hosts: Object.keys(devices),
  };
};

export { createE2eCloud };
