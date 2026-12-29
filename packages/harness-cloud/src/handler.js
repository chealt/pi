import { SESSION_ID_PATTERN, waitsForUser } from "@chealt/harness-store/interface";
import {
  ACCESS_KINDS,
  ACCESS_PREFIX,
  KEY_ID_PATTERN,
  PREKEY_PREFIX,
  SYNC_PREFIX,
  validatePrekeyBundle,
} from "@chealt/harness-sync/protocol";
import { COOKIE_NAME, randomToken, readCookie, sha256, verifySigned } from "./auth.js";
import { createAccounts } from "./accounts.js";
import { isRunning } from "./running.js";
import { createIssueSources } from "./issue-sources.js";
import { createRunnerGithub } from "./runner-github.js";
import { createRunners } from "./runners.js";

const DEVICE_CODE_TTL_MS = 15 * 60 * 1000;
const DEVICE_POLL_SECONDS = 5;
/** Signal device ids run 1-127. */
const MAX_DEVICE_ID = 127;
/** A device that pushed within this window counts as syncing. */
const SYNCING_WINDOW_MS = 5 * 60 * 1000;
/** One-time prekeys a device may publish at once. */
const MAX_ONE_TIME_PREKEYS = 500;
const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/** The account reader key API (docs/architecture.md). */
const READER_KEY_PREFIX = "/v1/reader-key";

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
 * - `env.ACCOUNTS`: the `AccountObject` Durable Object namespace, one per
 *   owner, told about every indexed push to fan out session list changes.
 * - `env.DB`: the D1 database (see `migrations/`).
 * - `env.SESSION_SECRET`: signs session cookies.
 * - `env.UI_ORIGIN`: the UI Worker's origin, where people register and
 *   sign in with passkeys (see `accounts.js`) and approve CLI logins at
 *   its `/device`.
 * - `env.PASSKEY_RP_ID`: the passkeys' relying party ID when set (WebAuthn
 *   related origins); otherwise it is `UI_ORIGIN`'s host.
 * - `env.ORG_MEMBERS`: `org:username` pairs; the user may read sessions
 *   owned by `github:<org>` (synced by GitHub Actions before sync used
 *   API tokens only).
 *
 * - `env.RUNNER_SECRET_KEY`: encrypts runners' provider tokens and issue
 *   tracker tokens; without it, `SESSION_SECRET` does.
 * - `env.GITHUB_APP_CLIENT_ID`, `env.GITHUB_APP_SLUG` and
 *   `env.GITHUB_APP_CLIENT_SECRET`: the GitHub App people connect GitHub
 *   with (see `github-app.js`).
 * - `env.GITHUB_RUNNER_APP_CLIENT_ID`, `env.GITHUB_RUNNER_APP_SLUG` and
 *   `env.GITHUB_RUNNER_APP_CLIENT_SECRET`: the GitHub App that starts GitHub
 *   Actions runners (see `runner-github.js`).
 *
 * `options` replaces `now`, `webauthn`, `fetch` (to GitHub) and `githubUrl`
 * in tests; `dispatchers` starts
 * jobs on runners, `verifiers` checks a runner's provider token before it
 * is saved or replaced, and `healthChecks` checks whether a runner can take
 * a job, one per runner kind; `repositorySetup` sets up a GitHub runner's
 * repository (see `runners.js` and `providers.js`).
 */
const createCloudHandler = (env, options = {}) => {
  const now = options.now ?? Date.now;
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
  const issueSources = createIssueSources({
    env,
    db,
    now,
    HttpError,
    json,
    readJson,
    fetch: options.fetch,
    githubUrl: options.githubUrl,
    onError: options.onError,
  });
  const runners = createRunners({
    env,
    db,
    now,
    HttpError,
    json,
    readJson,
    dispatchers: options.dispatchers,
    verifiers: options.verifiers,
    healthChecks: options.healthChecks,
    repositorySetup: options.repositorySetup,
    github: createRunnerGithub({
      env,
      db,
      now,
      HttpError,
      json,
      readJson,
      fetch: options.fetch,
      githubUrl: options.githubUrl,
      onError: options.onError,
    }),
    issueToken: (...args) => issueToken(...args),
    onError: options.onError,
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
      ? {
          ...userPrincipal(session.user),
          kind: "user",
          ...(typeof session.credential === "string" ? { credentialId: session.credential } : {}),
        }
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

  /** The text of the first plaintext user prompt among `entries`, or null. */
  const firstPrompt = (entries) => {
    const entry = (Array.isArray(entries) ? entries : []).find(
      (item) => item?.type === "message" && item.message?.role === "user"
    );
    const content = entry?.message.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content
              .filter((block) => block?.type === "text")
              .map((block) => block.text)
              .join("\n")
          : "";
    return text.trim() === "" ? null : text.trim();
  };

  /**
   * Whether a push of `entries` from sequence `from` ends the dismissal made
   * at `dismissed`: it adds a message.
   */
  const endsDismissal = ({ from, entries }, dismissed) =>
    entries.some((entry, index) => from + index >= dismissed && entry?.type === "message");

  const indexSession = async (
    owner,
    id,
    { sequence, metadata, header },
    { prompt = null, waitsAgain = false } = {}
  ) => {
    await db
      .prepare(
        `INSERT INTO sessions (owner, id, cwd, timestamp, sequence, metadata, prompt, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (owner, id) DO UPDATE SET
           cwd = excluded.cwd, timestamp = excluded.timestamp, sequence = excluded.sequence,
           metadata = excluded.metadata, prompt = COALESCE(sessions.prompt, excluded.prompt),
           updated_at = excluded.updated_at,
           dismissed_sequence = CASE WHEN ? THEN NULL ELSE sessions.dismissed_sequence END`
      )
      .bind(
        owner,
        id,
        header?.cwd ?? metadata?.cwd ?? null,
        header?.timestamp ?? null,
        sequence,
        metadata === undefined ? null : JSON.stringify(metadata),
        prompt,
        now(),
        waitsAgain ? 1 : 0
      )
      .run();
  };

  /** Record that device token `tokenId` pushed session `id` of `owner`. */
  const touchDevice = async (owner, id, tokenId) => {
    if (tokenId === undefined) {
      return;
    }
    const at = now();
    await db.batch([
      db.prepare("UPDATE tokens SET last_seen_at = ? WHERE id = ?").bind(at, tokenId),
      db
        .prepare("UPDATE sessions SET token_id = ? WHERE owner = ? AND id = ?")
        .bind(tokenId, owner, id),
    ]);
  };

  const sync = async (request, url) => {
    const { owner, tokenId, kind } = await requirePrincipal(request, url);
    const [rawId, resource, ...rest] = url.pathname.slice(SYNC_PREFIX.length + 1).split("/");
    const id = decodeURIComponent(rawId);
    if (!SESSION_ID_PATTERN.test(id) || rest.length > 0) {
      throw new HttpError(404, "not found");
    }
    const route = `${request.method} ${resource ?? ""}`;
    if (kind === "sync") {
      // A sync token only checks the status of and writes sessions it pushed
      // itself, so a no-op push cannot claim another token's session.
      const row = await db
        .prepare("SELECT token_id FROM sessions WHERE owner = ? AND id = ?")
        .bind(owner, id)
        .first();
      if (row !== null && row.token_id !== tokenId) {
        throw new HttpError(404, `No session ${id}`);
      }
    }
    if (route === "GET ") {
      return callSession(owner, id, "/status");
    }
    if (route === "GET entries") {
      if (kind === "sync") {
        throw new HttpError(403, "A sync token only pushes sessions");
      }
      return callSession(owner, id, `/entries?from=${url.searchParams.get("from") ?? 0}`);
    }
    if (route === "POST entries" || route === "POST agent-events") {
      // While a runner continues the session, only it writes to it.
      await runners.assertWriter(owner, id, tokenId);
    }
    if (route === "POST entries") {
      const body = await request.text();
      const response = await callSession(owner, id, "/entries", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      if (!response.ok) {
        return response;
      }
      const result = await response.json();
      const existing = await db
        .prepare("SELECT prompt, dismissed_sequence FROM sessions WHERE owner = ? AND id = ?")
        .bind(owner, id)
        .first();
      let prompt = null;
      if (existing === null || existing.prompt === null) {
        // The first prompt may be in an earlier push, so read the whole log
        // once when the index does not have it yet.
        const { entries } = await (await callSession(owner, id, "/all")).json();
        prompt = firstPrompt(entries);
      }
      const dismissed = existing?.dismissed_sequence ?? null;
      const waitsAgain = dismissed !== null && endsDismissal(JSON.parse(body), dismissed);
      await indexSession(owner, id, result, { prompt, waitsAgain });
      await touchDevice(owner, id, tokenId);
      await notifyAccount(owner, id);
      return json({ sequence: result.sequence });
    }
    if (route === "POST agent-events") {
      const response = await callSession(owner, id, "/agent-events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: await request.text(),
      });
      if (response.ok) {
        await touchDevice(owner, id, tokenId);
      }
      return response;
    }
    throw new HttpError(405, "method not allowed");
  };

  // Access lists (@chealt/harness-sync/protocol): snapshot keys wrapped per
  // recipient or group, stored verbatim and only for the snapshot's owner.

  const accessApi = async (request, url) => {
    const { owner } = await requirePrincipal(request, url);
    const [snapshotId, kind, targetId, ...rest] = url.pathname
      .slice(ACCESS_PREFIX.length + 1)
      .split("/")
      .map(decodeURIComponent);
    if (!SESSION_ID_PATTERN.test(snapshotId ?? "") || rest.length > 0) {
      throw new HttpError(404, "not found");
    }
    if (kind === undefined) {
      if (request.method !== "GET") {
        throw new HttpError(405, "method not allowed");
      }
      const { results } = await db
        .prepare(
          "SELECT kind, target_id, ciphertext FROM sync_access WHERE owner = ? AND snapshot_id = ? ORDER BY rowid"
        )
        .bind(owner, snapshotId)
        .all();
      return json({
        entries: results.map((row) => ({
          snapshotId,
          [ACCESS_KINDS[row.kind]]: row.target_id,
          ciphertext: row.ciphertext,
        })),
      });
    }
    const field = Object.hasOwn(ACCESS_KINDS, kind) ? ACCESS_KINDS[kind] : undefined;
    if (field === undefined || !SESSION_ID_PATTERN.test(targetId ?? "")) {
      throw new HttpError(404, "not found");
    }
    if (request.method === "PUT") {
      const body = await request.json().catch(() => undefined);
      if (typeof body?.ciphertext !== "string" || body.ciphertext.length === 0) {
        throw new HttpError(400, "expected { ciphertext }");
      }
      await db
        .prepare(
          `INSERT INTO sync_access (owner, snapshot_id, kind, target_id, ciphertext, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (owner, snapshot_id, kind, target_id) DO UPDATE SET
             ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`
        )
        .bind(owner, snapshotId, kind, targetId, body.ciphertext, now())
        .run();
      return json({ snapshotId, [field]: targetId, ciphertext: body.ciphertext });
    }
    if (request.method === "DELETE") {
      const { meta } = await db
        .prepare(
          "DELETE FROM sync_access WHERE owner = ? AND snapshot_id = ? AND kind = ? AND target_id = ?"
        )
        .bind(owner, snapshotId, kind, targetId)
        .run();
      return json({ deleted: (meta?.changes ?? 0) > 0 });
    }
    throw new HttpError(405, "method not allowed");
  };

  // The read API, matching @chealt/harness-server's session endpoints.

  /** `metadata` without its `waitingForUser` when the question was dismissed. */
  const visibleMetadata = (metadata, row) => {
    if (metadata?.waitingForUser === undefined || row.dismissed_sequence === null) {
      return metadata;
    }
    const { waitingForUser: _dismissed, ...rest } = metadata;
    return rest;
  };

  const rowSummary = (row) => {
    const metadata = visibleMetadata(
      row.metadata === null ? undefined : JSON.parse(row.metadata),
      row
    );
    return {
      id: row.id,
      cwd: row.cwd ?? undefined,
      timestamp: row.timestamp ?? undefined,
      prompt: row.prompt ?? undefined,
      open: false,
      running: isRunning(metadata, row.updated_at, now()),
      owner: row.owner,
      // The device token that last pushed it (`GET /v1/tokens` ids), or null.
      tokenId: row.token_id ?? null,
      sequence: row.sequence,
      updatedAt: new Date(row.updated_at).toISOString(),
      metadata,
    };
  };

  /**
   * Tell `owner`'s account object that session `id` changed, with its list
   * item. A failure only loses the live update, never the push.
   */
  const notifyAccount = async (owner, id) => {
    if (env.ACCOUNTS === undefined) {
      return;
    }
    try {
      const row = await db
        .prepare("SELECT * FROM sessions WHERE owner = ? AND id = ?")
        .bind(owner, id)
        .first();
      if (row === null) {
        return;
      }
      const response = await env.ACCOUNTS.get(env.ACCOUNTS.idFromName(owner)).fetch(
        new Request("https://account/notify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ session: rowSummary(row) }),
        })
      );
      if (!response.ok) {
        throw new Error(`The account object answered ${response.status} for ${owner}`);
      }
    } catch (error) {
      options.onError?.(error);
    }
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
    // Sessions indexed before the prompt column existed, and not pushed to
    // since, have no prompt yet: read it from their log and store it.
    await Promise.all(
      results
        .filter((row) => row.prompt === null || row.prompt === undefined)
        .map(async (row) => {
          const response = await callSession(row.owner, row.id, "/all");
          if (!response.ok) {
            return;
          }
          const prompt = firstPrompt((await response.json()).entries);
          if (prompt !== null) {
            row.prompt = prompt;
            await db
              .prepare(
                "UPDATE sessions SET prompt = ? WHERE owner = ? AND id = ? AND prompt IS NULL"
              )
              .bind(prompt, row.owner, row.id)
              .run();
          }
        })
    );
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
      waitingForUser: !summary.running && row.dismissed_sequence === null && waitsForUser(entries),
      owner: row.owner,
      metadata: visibleMetadata(metadata, row),
      entries,
    });
  };

  /** Stop listing a session as waiting for an answer, until it gets another message. */
  const dismissQuestion = async (who, id) => {
    if (who.kind !== "user" && who.kind !== "device") {
      throw new HttpError(403, "Only users dismiss questions");
    }
    const row = await findSession(who, id);
    await db
      .prepare("UPDATE sessions SET dismissed_sequence = sequence WHERE owner = ? AND id = ?")
      .bind(row.owner, id)
      .run();
    await notifyAccount(row.owner, id);
    return json({ id, waitingForUser: false });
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

  /**
   * `GET /sessions/events`: the `session` events of every owner `who` may
   * read, merged into one stream, in the format of harness-server's
   * `GET /sessions/events`. Each owner's `AccountObject` streams its own;
   * this forwards their `session` frames and sends its own heartbeats.
   */
  const streamSessionList = async (who, request) => {
    if (env.ACCOUNTS === undefined) {
      throw new HttpError(404, "Session list events are not configured");
    }
    const aborter = new AbortController();
    request.signal?.addEventListener("abort", () => aborter.abort());
    const upstreams = await Promise.all(
      who.owners.map((owner) =>
        env.ACCOUNTS.get(env.ACCOUNTS.idFromName(owner)).fetch(
          new Request("https://account/events", { signal: aborter.signal })
        )
      )
    );
    const encoder = new TextEncoder();
    let cleanup;
    const body = new ReadableStream({
      start(controller) {
        const readers = upstreams.map((response) => response.body.getReader());
        const close = () => {
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        };
        const send = (text) => {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup?.();
          }
        };
        send("retry: 1000\n\n");
        const heartbeat = setInterval(() => send(": ping\n\n"), 15_000);
        cleanup = () => {
          clearInterval(heartbeat);
          aborter.abort();
          for (const reader of readers) {
            reader.cancel().catch(() => {});
          }
        };
        aborter.signal.addEventListener("abort", () => {
          clearInterval(heartbeat);
          close();
        });
        request.signal?.addEventListener("abort", () => cleanup());
        // The client may have left before the owner streams opened.
        if (aborter.signal.aborted) {
          cleanup();
          close();
          return;
        }
        for (const reader of readers) {
          (async () => {
            // One decoder per stream: a stateful decoder can't interleave
            // chunks of different streams.
            const decoder = new TextDecoder();
            let buffer = "";
            for (;;) {
              const { value, done } = await reader.read();
              if (done) {
                break;
              }
              buffer += decoder.decode(value, { stream: true });
              let end;
              while ((end = buffer.indexOf("\n\n")) !== -1) {
                const frame = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                if (frame.split("\n").includes("event: session")) {
                  send(`${frame}\n\n`);
                }
              }
            }
            // An owner's stream ended (e.g. the object was evicted): end this
            // one too, so the client reconnects to all of them.
            cleanup();
            aborter.abort();
          })().catch(() => {
            cleanup();
          });
        }
      },
      cancel() {
        cleanup?.();
      },
    });
    return new Response(body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
      },
    });
  };

  const sessionsApi = async (request, url) => {
    const who = await requirePrincipal(request, url);
    if (who.kind === "sync") {
      throw new HttpError(403, "A sync token only pushes sessions");
    }
    const [, id, action, extra] = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (request.method === "POST" && action === "dismiss" && extra === undefined) {
      return dismissQuestion(who, id);
    }
    if (request.method !== "GET") {
      throw new HttpError(405, "The cloud read API is read-only");
    }
    if (id === undefined) {
      return listSessions(who, url);
    }
    if (id === "events" && action === undefined) {
      return streamSessionList(who, request);
    }
    if (extra === undefined && action === undefined) {
      return describeSession(who, id);
    }
    if (extra === undefined && action === "events") {
      return streamSession(who, id, request, url);
    }
    throw new HttpError(404, "Not found");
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
    // The Signal address name, and the `:userId` of the prekey API: the username.
    const userId = row.owner.startsWith("user:") ? row.owner.slice("user:".length) : row.owner;
    return json({ token: issued.token, tokenId: issued.id, userId, deviceId });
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

  // API tokens. A device's name stays under 100 characters.

  const MAX_LABEL_LENGTH = 99;

  const tokensApi = async (request, url) => {
    const who = await requirePrincipal(request, url);
    if (who.kind !== "user" && who.kind !== "device") {
      throw new HttpError(403, "Only users manage tokens");
    }
    const [, , id, extra] = url.pathname.split("/").filter(Boolean);
    if (id === undefined && request.method === "POST") {
      if (who.kind !== "user") {
        throw new HttpError(403, "Sign in to create a token");
      }
      const { label } = await readJson(request);
      const name = typeof label === "string" ? label.trim().slice(0, 100) : "";
      if (name === "") {
        throw new HttpError(400, "Name the token");
      }
      const issued = await issueToken({ owner: who.owner, kind: "sync", label: name });
      return json({ id: issued.id, token: issued.token, label: name }, 201);
    }
    if (id === undefined && request.method === "GET") {
      const kind = url.searchParams.get("kind") === "sync" ? "sync" : "device";
      const { results } = await db
        .prepare(
          "SELECT id, kind, label, created_at, expires_at, revoked_at, device_id, last_seen_at FROM tokens WHERE owner = ? AND kind = ? ORDER BY created_at DESC"
        )
        .bind(who.owner, kind)
        .all();
      const { results: sessions } = await db
        .prepare(
          "SELECT token_id, metadata, updated_at FROM sessions WHERE owner = ? AND token_id IS NOT NULL"
        )
        .bind(who.owner)
        .all();
      const at = now();
      const running = new Map();
      for (const row of sessions) {
        const metadata = row.metadata === null ? undefined : JSON.parse(row.metadata);
        if (isRunning(metadata, row.updated_at, at)) {
          running.set(row.token_id, (running.get(row.token_id) ?? 0) + 1);
        }
      }
      return json(
        results.map((row) => ({
          ...row,
          running_sessions: running.get(row.id) ?? 0,
          syncing:
            row.revoked_at === null &&
            typeof row.last_seen_at === "number" &&
            at - row.last_seen_at < SYNCING_WINDOW_MS,
        }))
      );
    }
    if (id !== undefined && extra === undefined && request.method === "PATCH") {
      if (who.kind !== "user") {
        throw new HttpError(403, "Sign in to rename a device");
      }
      const { label } = await readJson(request);
      const name = typeof label === "string" ? label.trim() : "";
      if (name === "") {
        throw new HttpError(400, "Name the device");
      }
      if (name.length > MAX_LABEL_LENGTH) {
        throw new HttpError(400, `Keep the name under ${MAX_LABEL_LENGTH + 1} characters`);
      }
      const { meta } = await db
        .prepare("UPDATE tokens SET label = ? WHERE id = ? AND owner = ?")
        .bind(name, id, who.owner)
        .run();
      if (meta?.changes === 0) {
        throw new HttpError(404, "No such token");
      }
      return json({ id, label: name });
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

  // Prekey bundles for end-to-end encryption, as in the sync protocol
  // (@chealt/harness-sync/protocol). `:userId` is a username; a user only
  // publishes and inspects their own devices' bundles.

  const prekeyOwner = (userId) => `user:${userId.toLowerCase()}`;

  const requirePrekeyOwner = async (request, url, userId) => {
    const who = await requirePrincipal(request, url);
    if ((who.kind !== "user" && who.kind !== "device") || who.owner !== prekeyOwner(userId)) {
      throw new HttpError(403, "Only the user publishes their prekeys");
    }
    return who.owner;
  };

  const publishPrekeys = async (request, url, userId, deviceId) => {
    const owner = await requirePrekeyOwner(request, url, userId);
    const body = await readJson(request);
    const error = validatePrekeyBundle(body);
    if (error !== undefined) {
      throw new HttpError(400, error);
    }
    if (body.oneTimePrekeys.length > MAX_ONE_TIME_PREKEYS) {
      throw new HttpError(400, `at most ${MAX_ONE_TIME_PREKEYS} one-time prekeys`);
    }
    if (body.deviceId !== deviceId) {
      throw new HttpError(400, "deviceId does not match the path");
    }
    const { id, key, signature } = body.signedPrekey;
    const kyber =
      body.kyberPrekey === undefined
        ? null
        : JSON.stringify({
            id: body.kyberPrekey.id,
            key: body.kyberPrekey.key,
            signature: body.kyberPrekey.signature,
          });
    // The bundle replaces the device's previous one, one-time prekeys included.
    await db.batch([
      db
        .prepare(
          `INSERT INTO prekey_bundles
             (owner, device_id, identity_key, signed_prekey, registration_id, kyber_prekey, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (owner, device_id) DO UPDATE SET
             identity_key = excluded.identity_key, signed_prekey = excluded.signed_prekey,
             registration_id = excluded.registration_id, kyber_prekey = excluded.kyber_prekey,
             updated_at = excluded.updated_at`
        )
        .bind(
          owner,
          deviceId,
          body.identityKey,
          JSON.stringify({ id, key, signature }),
          body.registrationId ?? null,
          kyber,
          now()
        ),
      db
        .prepare("DELETE FROM one_time_prekeys WHERE owner = ? AND device_id = ?")
        .bind(owner, deviceId),
      ...body.oneTimePrekeys.map((prekey) =>
        db
          .prepare(
            "INSERT INTO one_time_prekeys (owner, device_id, key_id, public_key) VALUES (?, ?, ?, ?)"
          )
          .bind(owner, deviceId, prekey.id, prekey.key)
      ),
    ]);
    return json({ deviceId, oneTimePrekeys: body.oneTimePrekeys.length });
  };

  const prekeyStatus = async (request, url, userId, deviceId) => {
    const owner = await requirePrekeyOwner(request, url, userId);
    const bundle = await db
      .prepare("SELECT 1 FROM prekey_bundles WHERE owner = ? AND device_id = ?")
      .bind(owner, deviceId)
      .first();
    if (bundle === null) {
      throw new HttpError(404, "No prekey bundle for this device");
    }
    const { results } = await db
      .prepare(
        "SELECT key_id FROM one_time_prekeys WHERE owner = ? AND device_id = ? ORDER BY rowid"
      )
      .bind(owner, deviceId)
      .all();
    return json({ deviceId, oneTimePrekeyIds: results.map((row) => row.key_id) });
  };

  const fetchPrekeys = async (request, url, userId) => {
    const who = await requirePrincipal(request, url);
    if (who.kind !== "user" && who.kind !== "device") {
      throw new HttpError(403, "Only users and their devices read prekeys");
    }
    const owner = prekeyOwner(userId);
    const { results } = await db
      .prepare(
        `SELECT device_id, identity_key, signed_prekey, registration_id, kyber_prekey
         FROM prekey_bundles WHERE owner = ? ORDER BY device_id`
      )
      .bind(owner)
      .all();
    if (results.length === 0) {
      throw new HttpError(404, `No prekey bundle for ${userId}`);
    }
    const bundles = [];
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
      bundles.push({
        deviceId: row.device_id,
        identityKey: row.identity_key,
        signedPrekey: JSON.parse(row.signed_prekey),
        ...(consumed === null
          ? {}
          : { oneTimePrekey: { id: consumed.key_id, key: consumed.public_key } }),
        ...(row.registration_id === null ? {} : { registrationId: row.registration_id }),
        ...(row.kyber_prekey === null ? {} : { kyberPrekey: JSON.parse(row.kyber_prekey) }),
      });
    }
    return json({ userId, bundles });
  };

  const prekeysApi = (request, url) => {
    const [userId, devices, deviceId, ...rest] = url.pathname
      .slice(PREKEY_PREFIX.length + 1)
      .split("/")
      .map(decodeURIComponent);
    if (!KEY_ID_PATTERN.test(userId ?? "") || rest.length > 0) {
      throw new HttpError(404, "not found");
    }
    if (devices === undefined) {
      if (request.method === "GET") {
        return fetchPrekeys(request, url, userId);
      }
      throw new HttpError(405, "method not allowed");
    }
    if (devices !== "devices" || !KEY_ID_PATTERN.test(deviceId ?? "")) {
      throw new HttpError(404, "not found");
    }
    if (request.method === "PUT") {
      return publishPrekeys(request, url, userId, deviceId);
    }
    if (request.method === "GET") {
      return prekeyStatus(request, url, userId, deviceId);
    }
    throw new HttpError(405, "method not allowed");
  };

  // The account reader key: an X25519 public key anyone signed in may fetch,
  // and the private key wrapped once per passkey. Only the owner stores
  // them, and only the owner gets back the copy for the passkey they signed
  // in with.

  // Adds or replaces the wrapped copy for one passkey, keeping the others,
  // so a passkey added while the key is unlocked can read too.
  const readerKeyWrapApi = async (request, url, userId, credentialId) => {
    if (!KEY_ID_PATTERN.test(userId)) {
      throw new HttpError(404, "not found");
    }
    if (request.method !== "PUT") {
      throw new HttpError(405, "method not allowed");
    }
    const owner = prekeyOwner(userId);
    const who = await requirePrincipal(request, url);
    if ((who.kind !== "user" && who.kind !== "device") || who.owner !== owner) {
      throw new HttpError(403, "Only the user stores their reader key");
    }
    const body = await request.json().catch(() => undefined);
    if (typeof body?.wrappedKey !== "string" || body.wrappedKey === "") {
      throw new HttpError(400, "expected { wrappedKey: string }");
    }
    const key = await db.prepare("SELECT 1 FROM reader_keys WHERE owner = ?").bind(owner).first();
    if (key === null) {
      throw new HttpError(404, `No reader key for ${userId}`);
    }
    const passkey = await db
      .prepare(
        "SELECT credentials.id FROM credentials JOIN users ON users.id = credentials.user_id WHERE lower(users.username) = ? AND credentials.id = ?"
      )
      .bind(userId.toLowerCase(), credentialId)
      .first();
    if (passkey === null) {
      throw new HttpError(400, `not a passkey of ${userId}: ${credentialId}`);
    }
    await db
      .prepare(
        `INSERT INTO reader_key_wraps (owner, credential_id, wrapped_key, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (owner, credential_id) DO UPDATE SET
           wrapped_key = excluded.wrapped_key, updated_at = excluded.updated_at`
      )
      .bind(owner, credentialId, body.wrappedKey, now())
      .run();
    return json({ userId, credentialId, stored: 1 });
  };

  const readerKeyApi = async (request, url) => {
    const rest = url.pathname.slice(READER_KEY_PREFIX.length + 1);
    const wrapMatch = /^([^/]+)\/wraps\/([^/]+)$/.exec(rest);
    if (wrapMatch) {
      return readerKeyWrapApi(
        request,
        url,
        decodeURIComponent(wrapMatch[1]),
        decodeURIComponent(wrapMatch[2])
      );
    }
    const userId = decodeURIComponent(rest);
    if (!KEY_ID_PATTERN.test(userId)) {
      throw new HttpError(404, "not found");
    }
    const owner = prekeyOwner(userId);
    if (request.method === "PUT") {
      const who = await requirePrincipal(request, url);
      if ((who.kind !== "user" && who.kind !== "device") || who.owner !== owner) {
        throw new HttpError(403, "Only the user stores their reader key");
      }
      const body = await request.json().catch(() => undefined);
      const wrapped = body?.wrappedKeys ?? {};
      if (
        typeof body?.publicKey !== "string" ||
        body.publicKey === "" ||
        typeof wrapped !== "object" ||
        Array.isArray(wrapped) ||
        Object.values(wrapped).some((value) => typeof value !== "string" || value === "")
      ) {
        throw new HttpError(400, "expected { publicKey, wrappedKeys: { [credentialId]: string } }");
      }
      const { results: passkeys } = await db
        .prepare(
          "SELECT credentials.id FROM credentials JOIN users ON users.id = credentials.user_id WHERE lower(users.username) = ?"
        )
        .bind(userId.toLowerCase())
        .all();
      const known = new Set(passkeys.map(({ id }) => id));
      const unknown = Object.keys(wrapped).filter((id) => !known.has(id));
      if (unknown.length > 0) {
        throw new HttpError(400, `not a passkey of ${userId}: ${unknown.join(", ")}`);
      }
      // A new key pair replaces every wrapped copy of the old one.
      await db.batch([
        db
          .prepare(
            `INSERT INTO reader_keys (owner, public_key, updated_at) VALUES (?, ?, ?)
             ON CONFLICT (owner) DO UPDATE SET
               public_key = excluded.public_key, updated_at = excluded.updated_at`
          )
          .bind(owner, body.publicKey, now()),
        db.prepare("DELETE FROM reader_key_wraps WHERE owner = ?").bind(owner),
        ...Object.entries(wrapped).map(([credentialId, key]) =>
          db
            .prepare(
              "INSERT INTO reader_key_wraps (owner, credential_id, wrapped_key, updated_at) VALUES (?, ?, ?, ?)"
            )
            .bind(owner, credentialId, key, now())
        ),
      ]);
      return json({ userId, stored: Object.keys(wrapped).length });
    }
    if (request.method === "GET") {
      const who = await requirePrincipal(request, url);
      const row = await db
        .prepare("SELECT public_key FROM reader_keys WHERE owner = ?")
        .bind(owner)
        .first();
      if (row === null) {
        throw new HttpError(404, `No reader key for ${userId}`);
      }
      const wrap =
        who.owner === owner && who.credentialId !== undefined
          ? await db
              .prepare(
                "SELECT wrapped_key FROM reader_key_wraps WHERE owner = ? AND credential_id = ?"
              )
              .bind(owner, who.credentialId)
              .first()
          : null;
      return json({
        userId,
        publicKey: row.public_key,
        ...(wrap === null ? {} : { wrappedKey: wrap.wrapped_key }),
      });
    }
    throw new HttpError(405, "method not allowed");
  };

  const route = (request, url) => {
    const { pathname } = url;
    const method = request.method;
    if (pathname.startsWith(`${ACCESS_PREFIX}/`)) {
      return accessApi(request, url);
    }
    if (pathname.startsWith(`${SYNC_PREFIX}/`)) {
      return sync(request, url);
    }
    if (pathname === "/sessions" || pathname.startsWith("/sessions/")) {
      return sessionsApi(request, url);
    }
    if (pathname === "/v1/sessions/events") {
      return sessionsApi(request, new URL("/sessions/events" + url.search, url));
    }
    if (pathname === "/v1/tokens" || pathname.startsWith("/v1/tokens/")) {
      return tokensApi(request, url);
    }
    if (pathname === "/v1/issue-sources" || pathname.startsWith("/v1/issue-sources/")) {
      return requirePrincipal(request, url).then((who) =>
        issueSources.issueSourcesApi(who, request, url)
      );
    }
    if (pathname === "/v1/runners" || pathname.startsWith("/v1/runners/")) {
      return requirePrincipal(request, url).then((who) => runners.runnersApi(who, request, url));
    }
    if (pathname === "/v1/presence") {
      return requirePrincipal(request, url).then((who) => runners.presenceApi(who, request));
    }
    if (pathname === "/v1/jobs" || pathname.startsWith("/v1/jobs/")) {
      return requirePrincipal(request, url).then((who) => runners.jobsApi(who, request, url));
    }
    const continueMatch = /^\/v1\/sessions\/([^/]+)\/continue$/.exec(pathname);
    if (continueMatch !== null) {
      if (method !== "POST") {
        throw new HttpError(405, "method not allowed");
      }
      return requirePrincipal(request, url).then((who) =>
        runners.continueSession(who, decodeURIComponent(continueMatch[1]), request)
      );
    }
    if (pathname.startsWith(`${PREKEY_PREFIX}/`)) {
      return prekeysApi(request, url);
    }
    if (pathname.startsWith(`${READER_KEY_PREFIX}/`)) {
      return readerKeyApi(request, url);
    }
    const routes = {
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
