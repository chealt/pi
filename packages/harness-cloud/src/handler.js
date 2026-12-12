import { SESSION_ID_PATTERN } from "@chealt/harness-store/interface";
import { SYNC_PREFIX } from "@chealt/harness-sync/protocol";
import {
  ACTIONS_TOKEN_TTL_MS,
  COOKIE_NAME,
  COOKIE_TTL_MS,
  cookie,
  createOidcVerifier,
  randomToken,
  readCookie,
  repositoryAllowed,
  repositoryOwner,
  sha256,
  sign,
  verifySigned,
} from "./auth.js";

const DEVICE_CODE_TTL_MS = 15 * 60 * 1000;
const DEVICE_POLL_SECONDS = 5;
const STATE_COOKIE = "chealt_oauth";
const HANDOFF_TTL_MS = 60 * 1000;
const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });

const html = (body, status = 200, headers = {}) =>
  new Response(`<!doctype html><meta charset="utf-8"><title>chealt harness</title>${body}`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
  });

const escapeHtml = (text) =>
  String(text).replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]
  );

const redirect = (location, headers = {}) =>
  new Response(null, { status: 302, headers: { location, ...headers } });

const readJson = async (request) => {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, "The request body is not valid JSON");
  }
};

const userCode = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const code = [...bytes].map((byte) => USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length]);
  return `${code.slice(0, 4).join("")}-${code.slice(4).join("")}`;
};

/** `chealt:alice,chealt:bob` → the extra owners each GitHub login may read. */
const parseMembers = (value) => {
  const members = new Map();
  for (const pair of String(value ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)) {
    const [org, login] = pair.toLowerCase().split(":");
    if (org && login) {
      members.set(login, [...(members.get(login) ?? []), `github:${org}`]);
    }
  }
  return members;
};

const listOf = (value) =>
  String(value ?? "")
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);

/**
 * The cloud sync server as a `fetch(Request) => Response` handler over
 * Cloudflare bindings:
 *
 * - `env.SESSIONS`: the `SessionObject` Durable Object namespace.
 * - `env.DB`: the D1 database (see `migrations/`).
 * - `env.SESSION_SECRET`: signs cookies.
 * - `env.GITHUB_CLIENT_ID`, `env.GITHUB_CLIENT_SECRET`: GitHub OAuth app.
 * - `env.UI_ORIGIN`: the UI Worker's origin. A GitHub sign-in may return
 *   there, with a single-use code the UI exchanges for the session at
 *   `POST /v1/auth/handoff`, so the UI signs users in with this server's
 *   OAuth app.
 * - `env.ALLOWED_USERS`: GitHub logins that may sign in (empty: anyone).
 * - `env.ALLOWED_REPOSITORIES`: repositories (`owner/repo`, `owner/*`)
 *   whose GitHub Actions may sync.
 * - `env.ORG_MEMBERS`: `org:login` pairs; the login may read sessions owned
 *   by `github:<org>` (GitHub Actions sessions belong to the repository
 *   owner).
 * - `env.REPOSITORY_OWNERS`: `owner/repo[@repository_owner_id]=owner`
 *   pairs (`owner/*` allowed) mapping a repository's GitHub Actions to the
 *   harness-cloud owner they act as. When set, unmapped repositories are
 *   rejected; when empty, they act as `github:<repository_owner>`.
 * - `env.OIDC_AUDIENCE`: the audience of GitHub OIDC tokens.
 *
 * `options` replaces `fetch` (for GitHub), `now` and `verifyOidc` in tests.
 */
const createCloudHandler = (env, options = {}) => {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const verifyOidc =
    options.verifyOidc ??
    createOidcVerifier({ audience: env.OIDC_AUDIENCE || undefined, fetch: fetchImpl, now });
  const db = env.DB;
  const members = parseMembers(env.ORG_MEMBERS);

  const userPrincipal = (login) => {
    const name = login.toLowerCase();
    return { owner: `github:${name}`, owners: [`github:${name}`, ...(members.get(name) ?? [])] };
  };

  // Tokens.

  const issueToken = async ({ owner, kind, label, ttlMs }) => {
    const token = `chs_${randomToken()}`;
    const id = randomToken(9);
    const expiresAt = ttlMs === undefined ? null : now() + ttlMs;
    await db
      .prepare(
        "INSERT INTO tokens (id, hash, owner, kind, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(id, await sha256(token), owner, kind, label ?? null, now(), expiresAt)
      .run();
    return {
      id,
      token,
      expiresAt: expiresAt === null ? undefined : new Date(expiresAt).toISOString(),
    };
  };

  const tokenPrincipal = async (token) => {
    const row = await db
      .prepare("SELECT id, owner, kind, expires_at, revoked_at FROM tokens WHERE hash = ?")
      .bind(await sha256(token))
      .first();
    if (row === null || row.revoked_at !== null || (row.expires_at ?? Infinity) <= now()) {
      return undefined;
    }
    const login = row.owner.slice("github:".length);
    const owners = row.kind === "device" ? userPrincipal(login).owners : [row.owner];
    return { owner: row.owner, owners, kind: row.kind, tokenId: row.id };
  };

  const principal = async (request, url) => {
    const bearer = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
    const token = bearer ?? url.searchParams.get("token");
    if (token) {
      return tokenPrincipal(token);
    }
    const session = await verifySigned(env.SESSION_SECRET, readCookie(request, COOKIE_NAME), {
      now: now(),
    });
    return session === undefined ? undefined : { ...userPrincipal(session.login), kind: "user" };
  };

  const requirePrincipal = async (request, url) => {
    const found = await principal(request, url);
    if (found === undefined) {
      throw new HttpError(401, "unauthorized");
    }
    return found;
  };

  // Sessions.

  const stub = (owner, id) => env.SESSIONS.get(env.SESSIONS.idFromName(`${owner}/${id}`));

  const callSession = (owner, id, path, init) =>
    stub(owner, id).fetch(new Request(`https://session${path}`, init));

  const indexSession = async (owner, id, { sequence, metadata, header }) => {
    await db
      .prepare(
        `INSERT INTO sessions (owner, id, cwd, timestamp, sequence, metadata, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (owner, id) DO UPDATE SET
           cwd = excluded.cwd, timestamp = excluded.timestamp, sequence = excluded.sequence,
           metadata = excluded.metadata, updated_at = excluded.updated_at`
      )
      .bind(
        owner,
        id,
        header?.cwd ?? metadata?.cwd ?? null,
        header?.timestamp ?? null,
        sequence,
        metadata === undefined ? null : JSON.stringify(metadata),
        now()
      )
      .run();
  };

  const sync = async (request, url) => {
    const { owner } = await requirePrincipal(request, url);
    const [rawId, resource, ...rest] = url.pathname.slice(SYNC_PREFIX.length + 1).split("/");
    const id = decodeURIComponent(rawId);
    if (!SESSION_ID_PATTERN.test(id) || rest.length > 0) {
      throw new HttpError(404, "not found");
    }
    const route = `${request.method} ${resource ?? ""}`;
    if (route === "GET ") {
      return callSession(owner, id, "/status");
    }
    if (route === "GET entries") {
      return callSession(owner, id, `/entries?from=${url.searchParams.get("from") ?? 0}`);
    }
    if (route === "POST entries") {
      const response = await callSession(owner, id, "/entries", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: await request.text(),
      });
      if (!response.ok) {
        return response;
      }
      const result = await response.json();
      await indexSession(owner, id, result);
      return json({ sequence: result.sequence });
    }
    throw new HttpError(405, "method not allowed");
  };

  // The read API, matching @chealt/harness-server's session endpoints.

  const rowSummary = (row) => {
    const metadata = row.metadata === null ? undefined : JSON.parse(row.metadata);
    return {
      id: row.id,
      cwd: row.cwd ?? undefined,
      timestamp: row.timestamp ?? undefined,
      open: false,
      running: metadata?.status === "active",
      owner: row.owner,
      sequence: row.sequence,
      updatedAt: new Date(row.updated_at).toISOString(),
      metadata,
    };
  };

  const placeholders = (values) => values.map(() => "?").join(", ");

  const listSessions = async ({ owners }, url) => {
    const query = url.searchParams.get("q");
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 100) || 100, 500);
    const search = query ? " AND (id LIKE ? OR cwd LIKE ? OR metadata LIKE ?)" : "";
    const pattern = `%${query?.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    const { results } = await db
      .prepare(
        `SELECT * FROM sessions WHERE owner IN (${placeholders(owners)})${search.replaceAll(
          "LIKE ?",
          "LIKE ? ESCAPE '\\'"
        )} ORDER BY updated_at DESC LIMIT ?`
      )
      .bind(...owners, ...(query ? [pattern, pattern, pattern] : []), limit)
      .all();
    return json(results.map(rowSummary));
  };

  const findSession = async ({ owners }, id) => {
    if (!SESSION_ID_PATTERN.test(id)) {
      throw new HttpError(404, `No session ${id}`);
    }
    const row = await db
      .prepare(
        `SELECT * FROM sessions WHERE id = ? AND owner IN (${placeholders(owners)}) ORDER BY updated_at DESC LIMIT 1`
      )
      .bind(id, ...owners)
      .first();
    if (row === null) {
      throw new HttpError(404, `No session ${id}`);
    }
    return row;
  };

  const describeSession = async (who, id) => {
    const row = await findSession(who, id);
    const { entries, metadata } = await (await callSession(row.owner, id, "/all")).json();
    const summary = rowSummary(row);
    return json({
      id,
      cwd: summary.cwd,
      config: {
        model: metadata?.model,
        thinkingLevel: metadata?.thinkingLevel,
        tools: metadata?.tools,
      },
      running: summary.running,
      needsResume: false,
      owner: row.owner,
      metadata,
      entries,
    });
  };

  const streamSession = async (who, id, request, url) => {
    const row = await findSession(who, id);
    const lastEventId = request.headers.get("last-event-id") ?? url.searchParams.get("lastEventId");
    return callSession(
      row.owner,
      id,
      `/events${lastEventId === null ? "" : `?lastEventId=${encodeURIComponent(lastEventId)}`}`,
      { signal: request.signal }
    );
  };

  const sessionsApi = async (request, url) => {
    const who = await requirePrincipal(request, url);
    const [, id, action, extra] = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (request.method !== "GET") {
      throw new HttpError(405, "The cloud read API is read-only");
    }
    if (id === undefined) {
      return listSessions(who, url);
    }
    if (extra === undefined && action === undefined) {
      return describeSession(who, id);
    }
    if (extra === undefined && action === "events") {
      return streamSession(who, id, request, url);
    }
    throw new HttpError(404, "Not found");
  };

  // GitHub Actions.

  const githubActions = async (request) => {
    const { token } = await readJson(request);
    let claims;
    try {
      claims = await verifyOidc(token);
    } catch (error) {
      throw new HttpError(401, `invalid GitHub OIDC token: ${error.message}`);
    }
    if (!repositoryAllowed(env.ALLOWED_REPOSITORIES, claims.repository)) {
      throw new HttpError(403, `${claims.repository} may not sync`);
    }
    let owner = `github:${String(claims.repository_owner).toLowerCase()}`;
    if (String(env.REPOSITORY_OWNERS ?? "").trim()) {
      owner = repositoryOwner(env.REPOSITORY_OWNERS, claims);
      if (!owner) {
        throw new HttpError(403, `${claims.repository} is not mapped to an owner`);
      }
    }
    const issued = await issueToken({
      owner,
      kind: "github-actions",
      label: `${claims.repository}#${claims.run_id ?? ""}`,
      ttlMs: ACTIONS_TOKEN_TTL_MS,
    });
    return json({ token: issued.token, expiresAt: issued.expiresAt });
  };

  // Device-code login for the CLI.

  const startDevice = async (request, url) => {
    const body = await request.json().catch(() => ({}));
    const deviceCode = randomToken();
    const code = userCode();
    await db
      .prepare("INSERT INTO device_codes (hash, user_code, label, expires_at) VALUES (?, ?, ?, ?)")
      .bind(
        await sha256(deviceCode),
        code,
        typeof body?.label === "string" ? body.label.slice(0, 100) : null,
        now() + DEVICE_CODE_TTL_MS
      )
      .run();
    const verificationUri = `${url.origin}/device`;
    return json({
      deviceCode,
      userCode: code,
      verificationUri,
      verificationUriComplete: `${verificationUri}?code=${code}`,
      expiresIn: DEVICE_CODE_TTL_MS / 1000,
      interval: DEVICE_POLL_SECONDS,
    });
  };

  const pollDevice = async (request) => {
    const { deviceCode } = await readJson(request);
    const hash = await sha256(String(deviceCode));
    const row = await db.prepare("SELECT * FROM device_codes WHERE hash = ?").bind(hash).first();
    if (row === null || row.expires_at <= now()) {
      throw new HttpError(400, "The login expired; start again", { code: "expired_token" });
    }
    if (row.owner === null) {
      throw new HttpError(400, "Waiting for approval", { code: "authorization_pending" });
    }
    await db.prepare("DELETE FROM device_codes WHERE hash = ?").bind(hash).run();
    const issued = await issueToken({
      owner: row.owner,
      kind: "device",
      label: row.label ?? "device login",
    });
    return json({ token: issued.token, tokenId: issued.id });
  };

  const devicePage = async (request, url) => {
    const who = await principal(request, url);
    if (who?.kind !== "user") {
      return redirect(`/auth/github/login?return=${encodeURIComponent(url.pathname + url.search)}`);
    }
    if (request.method === "GET") {
      const code = escapeHtml(url.searchParams.get("code") ?? "");
      return html(
        `<h1>Approve a CLI login</h1><p>Signed in as ${escapeHtml(who.owner)}.</p>` +
          `<form method="post"><label>Code <input name="code" value="${code}" autocomplete="off"></label>` +
          ` <button>Approve</button></form>`
      );
    }
    // A form post: refuse cross-site requests.
    if (request.headers.get("origin") !== url.origin) {
      throw new HttpError(403, "cross-site request");
    }
    const form = await request.formData();
    const code = String(form.get("code") ?? "")
      .trim()
      .toUpperCase();
    const { meta } = await db
      .prepare(
        "UPDATE device_codes SET owner = ? WHERE user_code = ? AND owner IS NULL AND expires_at > ?"
      )
      .bind(who.owner, code, now())
      .run();
    if (meta?.changes === 0) {
      return html("<p>Unknown or expired code.</p>", 400);
    }
    return html("<p>Approved. Return to your terminal.</p>");
  };

  // GitHub OAuth for UI users.

  const uiOrigin = () => (env.UI_ORIGIN ? new URL(env.UI_ORIGIN).origin : undefined);

  /** A path on this server, or a URL on the UI's origin; anything else is `/`. */
  const safeReturn = (value) => {
    if (typeof value !== "string") {
      return "/";
    }
    if (value.startsWith("/") && !value.startsWith("//")) {
      return value;
    }
    try {
      const target = new URL(value);
      return target.origin === uiOrigin() ? String(target) : "/";
    } catch {
      return "/";
    }
  };

  /**
   * A sign-in that returns to the UI: a single-use code, appended to the
   * return URL, that the UI exchanges for the session cookie's value.
   */
  const handoffLocation = async (login, target) => {
    const code = randomToken();
    await db
      .prepare("INSERT INTO login_handoffs (hash, login, expires_at) VALUES (?, ?, ?)")
      .bind(await sha256(code), login, now() + HANDOFF_TTL_MS)
      .run();
    const location = new URL(target);
    location.searchParams.set("code", code);
    return String(location);
  };

  /** The UI exchanges a handoff code for `{ session, maxAge }`, once. */
  const redeemHandoff = async (request) => {
    const { code } = await readJson(request);
    const hash = await sha256(String(code));
    const row = await db.prepare("SELECT * FROM login_handoffs WHERE hash = ?").bind(hash).first();
    await db
      .prepare("DELETE FROM login_handoffs WHERE hash = ? OR expires_at <= ?")
      .bind(hash, now())
      .run();
    if (row === null || row.expires_at <= now()) {
      throw new HttpError(400, "Unknown or expired sign-in code");
    }
    const session = await sign(env.SESSION_SECRET, { login: row.login }, { now: now() });
    return json({ session, maxAge: COOKIE_TTL_MS / 1000 });
  };

  const githubLogin = async (url) => {
    if (!env.GITHUB_CLIENT_ID || !env.SESSION_SECRET) {
      throw new HttpError(501, "GitHub login is not configured");
    }
    const state = randomToken();
    const signed = await sign(
      env.SESSION_SECRET,
      { state, return: safeReturn(url.searchParams.get("return")) },
      { ttlMs: 10 * 60 * 1000, now: now() }
    );
    const authorize = new URL("https://github.com/login/oauth/authorize");
    authorize.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
    authorize.searchParams.set("redirect_uri", `${url.origin}/auth/github/callback`);
    authorize.searchParams.set("state", state);
    authorize.searchParams.set("scope", "read:user");
    return redirect(String(authorize), {
      "set-cookie": cookie(STATE_COOKIE, signed, { maxAge: 600, path: "/auth/github" }),
    });
  };

  const githubCallback = async (request, url) => {
    const saved = await verifySigned(env.SESSION_SECRET, readCookie(request, STATE_COOKIE), {
      now: now(),
    });
    if (saved === undefined || saved.state !== url.searchParams.get("state")) {
      throw new HttpError(400, "The login state does not match; try again");
    }
    const exchange = await fetchImpl("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        code: url.searchParams.get("code"),
        redirect_uri: `${url.origin}/auth/github/callback`,
      }),
    });
    const { access_token: accessToken } = await exchange.json();
    if (!accessToken) {
      throw new HttpError(401, "GitHub refused the login");
    }
    const user = await (
      await fetchImpl("https://api.github.com/user", {
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: "application/vnd.github+json",
          "user-agent": "chealt-harness-cloud",
        },
      })
    ).json();
    const login = String(user.login ?? "").toLowerCase();
    const allowed = listOf(env.ALLOWED_USERS);
    if (!login || (allowed.length > 0 && !allowed.includes(login))) {
      throw new HttpError(403, `${login || "This account"} may not sign in`);
    }
    const value = await sign(env.SESSION_SECRET, { login }, { now: now() });
    const headers = new Headers({
      location: saved.return.startsWith("/")
        ? saved.return
        : await handoffLocation(login, saved.return),
    });
    headers.append("set-cookie", cookie(COOKIE_NAME, value, { maxAge: COOKIE_TTL_MS / 1000 }));
    headers.append("set-cookie", cookie(STATE_COOKIE, "", { maxAge: 0, path: "/auth/github" }));
    return new Response(null, { status: 302, headers });
  };

  // API tokens.

  const tokensApi = async (request, url) => {
    const who = await requirePrincipal(request, url);
    if (who.kind !== "user" && who.kind !== "device") {
      throw new HttpError(403, "Only users manage tokens");
    }
    const [, , id, extra] = url.pathname.split("/").filter(Boolean);
    if (id === undefined && request.method === "GET") {
      const { results } = await db
        .prepare(
          "SELECT id, kind, label, created_at, expires_at, revoked_at FROM tokens WHERE owner = ? AND kind = 'device' ORDER BY created_at DESC"
        )
        .bind(who.owner)
        .all();
      return json(results);
    }
    if (id !== undefined && extra === undefined && request.method === "DELETE") {
      const { meta } = await db
        .prepare(
          "UPDATE tokens SET revoked_at = ? WHERE id = ? AND owner = ? AND revoked_at IS NULL"
        )
        .bind(now(), id, who.owner)
        .run();
      if (meta?.changes === 0) {
        throw new HttpError(404, "No such token");
      }
      return json({ id, revoked: true });
    }
    throw new HttpError(405, "method not allowed");
  };

  // Prekey bundles for end-to-end encryption.

  const isKey = (value) => typeof value === "string" && value.length > 0 && value.length <= 4096;
  const isKeyId = (value) =>
    (typeof value === "string" && value.length > 0 && value.length <= 200) ||
    Number.isSafeInteger(value);

  const publishPrekeys = async (request, url) => {
    const { owner } = await requirePrincipal(request, url);
    const body = await readJson(request);
    const { deviceId, identityKey, signedPrekey, oneTimePrekeys = [] } = body ?? {};
    const valid =
      isKeyId(deviceId) &&
      isKey(identityKey) &&
      isKeyId(signedPrekey?.keyId) &&
      isKey(signedPrekey?.publicKey) &&
      isKey(signedPrekey?.signature) &&
      Array.isArray(oneTimePrekeys) &&
      oneTimePrekeys.length <= 500 &&
      oneTimePrekeys.every((key) => isKeyId(key?.keyId) && isKey(key?.publicKey));
    if (!valid) {
      throw new HttpError(400, "invalid prekey bundle");
    }
    const device = String(deviceId);
    const signed = {
      keyId: signedPrekey.keyId,
      publicKey: signedPrekey.publicKey,
      signature: signedPrekey.signature,
    };
    await db
      .prepare(
        `INSERT INTO prekey_bundles (owner, device_id, identity_key, signed_prekey, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (owner, device_id) DO UPDATE SET
           identity_key = excluded.identity_key, signed_prekey = excluded.signed_prekey,
           updated_at = excluded.updated_at`
      )
      .bind(owner, device, identityKey, JSON.stringify(signed), now())
      .run();
    for (const key of oneTimePrekeys) {
      await db
        .prepare(
          `INSERT INTO one_time_prekeys (owner, device_id, key_id, public_key) VALUES (?, ?, ?, ?)
           ON CONFLICT (owner, device_id, key_id) DO UPDATE SET public_key = excluded.public_key`
        )
        .bind(owner, device, String(key.keyId), key.publicKey)
        .run();
    }
    const { count } = await db
      .prepare("SELECT COUNT(*) AS count FROM one_time_prekeys WHERE owner = ? AND device_id = ?")
      .bind(owner, device)
      .first();
    return json({ deviceId: device, oneTimePrekeys: count });
  };

  const fetchPrekeys = async (request, url, login) => {
    await requirePrincipal(request, url);
    const owner = `github:${login.toLowerCase()}`;
    const { results } = await db
      .prepare(
        "SELECT device_id, identity_key, signed_prekey FROM prekey_bundles WHERE owner = ? ORDER BY device_id"
      )
      .bind(owner)
      .all();
    if (results.length === 0) {
      throw new HttpError(404, `No prekey bundle for ${login}`);
    }
    const devices = [];
    for (const row of results) {
      // One statement, so concurrent fetches never hand out the same key.
      const consumed = await db
        .prepare(
          `DELETE FROM one_time_prekeys WHERE rowid = (
             SELECT rowid FROM one_time_prekeys WHERE owner = ? AND device_id = ? ORDER BY rowid LIMIT 1
           ) RETURNING key_id, public_key`
        )
        .bind(owner, row.device_id)
        .first();
      devices.push({
        deviceId: row.device_id,
        identityKey: row.identity_key,
        signedPrekey: JSON.parse(row.signed_prekey),
        oneTimePrekey:
          consumed === null ? null : { keyId: consumed.key_id, publicKey: consumed.public_key },
      });
    }
    return json({ owner, devices });
  };

  const prekeysApi = (request, url) => {
    const [, , login, extra] = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (login === undefined && request.method === "POST") {
      return publishPrekeys(request, url);
    }
    if (login !== undefined && extra === undefined && request.method === "GET") {
      return fetchPrekeys(request, url, login);
    }
    throw new HttpError(405, "method not allowed");
  };

  const route = (request, url) => {
    const { pathname } = url;
    const method = request.method;
    if (pathname.startsWith(`${SYNC_PREFIX}/`)) {
      return sync(request, url);
    }
    if (pathname === "/sessions" || pathname.startsWith("/sessions/")) {
      return sessionsApi(request, url);
    }
    if (pathname === "/v1/tokens" || pathname.startsWith("/v1/tokens/")) {
      return tokensApi(request, url);
    }
    if (pathname === "/v1/prekeys" || pathname.startsWith("/v1/prekeys/")) {
      return prekeysApi(request, url);
    }
    const routes = {
      "POST /v1/auth/github-actions": () => githubActions(request),
      "POST /v1/auth/device": () => startDevice(request, url),
      "POST /v1/auth/device/token": () => pollDevice(request),
      "POST /v1/auth/handoff": () => redeemHandoff(request),
      "GET /device": () => devicePage(request, url),
      "POST /device": () => devicePage(request, url),
      "GET /auth/github/login": () => githubLogin(url),
      "GET /auth/github/callback": () => githubCallback(request, url),
      "POST /auth/logout": () =>
        json({ ok: true }, 200, { "set-cookie": cookie(COOKIE_NAME, "", { maxAge: 0 }) }),
    };
    const handler = routes[`${method} ${pathname}`];
    if (handler === undefined) {
      throw new HttpError(404, "Not found");
    }
    return handler();
  };

  return async (request) => {
    const url = new URL(request.url);
    try {
      return await route(request, url);
    } catch (error) {
      if (error instanceof HttpError) {
        return json({ error: error.message, ...error.extra }, error.status);
      }
      options.onError?.(error);
      return json({ error: "internal error" }, 500);
    }
  };
};

export { createCloudHandler };
