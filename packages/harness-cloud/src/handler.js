import { SESSION_ID_PATTERN } from "@chealt/harness-store/interface";
import { SYNC_PREFIX } from "@chealt/harness-sync/protocol";
import {
  ACTIONS_TOKEN_TTL_MS,
  COOKIE_NAME,
  createOidcVerifier,
  randomToken,
  readCookie,
  repositoryAllowed,
  repositoryOwner,
  sha256,
  verifySigned,
} from "./auth.js";
import { createAccounts } from "./accounts.js";

const DEVICE_CODE_TTL_MS = 15 * 60 * 1000;
const DEVICE_POLL_SECONDS = 5;
/** Signal device ids run 1-127. */
const MAX_DEVICE_ID = 127;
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

/** `chealt:alice,chealt:bob` → the extra owners each username may read. */
const parseMembers = (value) => {
  const members = new Map();
  for (const pair of String(value ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)) {
    const [org, username] = pair.toLowerCase().split(":");
    if (org && username) {
      members.set(username, [...(members.get(username) ?? []), `github:${org}`]);
    }
  }
  return members;
};

/**
 * The cloud sync server as a `fetch(Request) => Response` handler over
 * Cloudflare bindings:
 *
 * - `env.SESSIONS`: the `SessionObject` Durable Object namespace.
 * - `env.DB`: the D1 database (see `migrations/`).
 * - `env.SESSION_SECRET`: signs session cookies.
 * - `env.UI_ORIGIN`: the UI Worker's origin, the WebAuthn relying party.
 *   People register and sign in there with passkeys (see `accounts.js`),
 *   and approve CLI logins at its `/device`.
 * - `env.ALLOWED_REPOSITORIES`: repositories (`owner/repo`, `owner/*`)
 *   whose GitHub Actions may sync.
 * - `env.ORG_MEMBERS`: `org:username` pairs; the user may read sessions
 *   owned by `github:<org>` (GitHub Actions sessions belong to the
 *   repository owner).
 * - `env.REPOSITORY_OWNERS`: `owner/repo[@repository_owner_id]=owner`
 *   pairs (`owner/*` allowed) mapping a repository's GitHub Actions to the
 *   harness-cloud owner they act as. When set, unmapped repositories are
 *   rejected; when empty, they act as `github:<repository_owner>`.
 * - `env.OIDC_AUDIENCE`: the audience of GitHub OIDC tokens.
 *
 * `options` replaces `fetch` (for GitHub's JWKS), `now`, `verifyOidc` and
 * `webauthn` in tests.
 */
const createCloudHandler = (env, options = {}) => {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const verifyOidc =
    options.verifyOidc ??
    createOidcVerifier({ audience: env.OIDC_AUDIENCE || undefined, fetch: fetchImpl, now });
  const db = env.DB;
  const members = parseMembers(env.ORG_MEMBERS);

  /** A person: owner `user:<username>`, who also reads their orgs' sessions. */
  const userPrincipal = (username) => ({
    username,
    owner: `user:${username}`,
    owners: [`user:${username}`, ...(members.get(username) ?? [])],
  });
  const accounts = createAccounts({
    env,
    db,
    now,
    HttpError,
    webauthn: options.webauthn,
    sendEmail: options.sendEmail,
  });

  // Tokens.

  const issueToken = async ({ owner, kind, label, ttlMs, deviceId }) => {
    const token = `chs_${randomToken()}`;
    const id = randomToken(9);
    const expiresAt = ttlMs === undefined ? null : now() + ttlMs;
    await db
      .prepare(
        "INSERT INTO tokens (id, hash, owner, kind, label, created_at, expires_at, device_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(id, await sha256(token), owner, kind, label ?? null, now(), expiresAt, deviceId ?? null)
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
    if (row.kind === "device" && row.owner.startsWith("user:")) {
      return { ...userPrincipal(row.owner.slice("user:".length)), kind: "device", tokenId: row.id };
    }
    return { owner: row.owner, owners: [row.owner], kind: row.kind, tokenId: row.id };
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
    return typeof session?.user === "string"
      ? { ...userPrincipal(session.user), kind: "user" }
      : undefined;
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
    if (route === "POST agent-events") {
      return callSession(owner, id, "/agent-events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: await request.text(),
      });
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
    // People approve the login on the UI, where they are signed in.
    const verificationUri = `${env.UI_ORIGIN ? new URL(env.UI_ORIGIN).origin : url.origin}/device`;
    return json({
      deviceCode,
      userCode: code,
      verificationUri,
      verificationUriComplete: `${verificationUri}?code=${code}`,
      expiresIn: DEVICE_CODE_TTL_MS / 1000,
      interval: DEVICE_POLL_SECONDS,
    });
  };

  /** The lowest Signal device id (1-127) no live device token of `owner` holds. */
  const freeDeviceId = async (owner) => {
    const { results } = await db
      .prepare(
        "SELECT device_id FROM tokens WHERE owner = ? AND device_id IS NOT NULL AND revoked_at IS NULL"
      )
      .bind(owner)
      .all();
    const used = new Set(results.map((r) => Number(r.device_id)));
    for (let id = 1; id <= MAX_DEVICE_ID; id += 1) {
      if (!used.has(id)) {
        return id;
      }
    }
    throw new HttpError(409, `All ${MAX_DEVICE_ID} device ids are in use; revoke a device first`, {
      code: "too_many_devices",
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
    const deviceId = await freeDeviceId(row.owner);
    await db.prepare("DELETE FROM device_codes WHERE hash = ?").bind(hash).run();
    const issued = await issueToken({
      owner: row.owner,
      kind: "device",
      label: row.label ?? "device login",
      deviceId,
    });
    return json({ token: issued.token, tokenId: issued.id, userId: row.owner, deviceId });
  };

  /** A signed-in user approves a CLI login by its user code. */
  const approveDevice = async (request, url) => {
    const who = await requirePrincipal(request, url);
    if (who.kind !== "user") {
      throw new HttpError(403, "Sign in to approve a login");
    }
    const { userCode: raw } = await readJson(request);
    const code = String(raw ?? "")
      .trim()
      .toUpperCase();
    const { meta } = await db
      .prepare(
        "UPDATE device_codes SET owner = ? WHERE user_code = ? AND owner IS NULL AND expires_at > ?"
      )
      .bind(who.owner, code, now())
      .run();
    if (meta?.changes === 0) {
      throw new HttpError(404, "Unknown or expired code");
    }
    return json({ approved: true });
  };

  // Passkey accounts.

  const signedInUser = async (request, url) => {
    const who = await requirePrincipal(request, url);
    if (who.kind !== "user") {
      throw new HttpError(403, "Only people signed in with a passkey may do this");
    }
    return who;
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

  const fetchPrekeys = async (request, url, username) => {
    await requirePrincipal(request, url);
    const owner = `user:${username.toLowerCase()}`;
    const { results } = await db
      .prepare(
        "SELECT device_id, identity_key, signed_prekey FROM prekey_bundles WHERE owner = ? ORDER BY device_id"
      )
      .bind(owner)
      .all();
    if (results.length === 0) {
      throw new HttpError(404, `No prekey bundle for ${username}`);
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
    const [, , username, extra] = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (username === undefined && request.method === "POST") {
      return publishPrekeys(request, url);
    }
    if (username !== undefined && extra === undefined && request.method === "GET") {
      return fetchPrekeys(request, url, username);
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
      "POST /v1/auth/device/approve": () => approveDevice(request, url),
      "POST /v1/accounts/email": async () =>
        json(await accounts.startEmail(await readJson(request)), 202),
      "POST /v1/accounts/register/options": async () =>
        json(
          await accounts.registerOptions(await readJson(request), await principal(request, url))
        ),
      "POST /v1/accounts/register/verify": async () =>
        json(await accounts.registerVerify(await readJson(request), await principal(request, url))),
      "POST /v1/accounts/login/options": async () => json(await accounts.loginOptions()),
      "POST /v1/accounts/login/verify": async () =>
        json(await accounts.loginVerify(await readJson(request))),
      "GET /v1/accounts/me": async () => json(await accounts.me(await signedInUser(request, url))),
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
