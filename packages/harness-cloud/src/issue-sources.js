import { randomToken, sha256 } from "./auth.js";
import { createGithubApp } from "./github-app.js";
import { decryptSecret, encryptSecret, secretKey } from "./runners.js";

/** The issue trackers a user can connect (README: Issue trackers). */
const ISSUE_SOURCES = Object.freeze(["github", "linear", "jira"]);
const MAX_FIELD_LENGTH = 1000;
const MAX_SECRET_LENGTH = 4000;
/** How long the user has to authorize the GitHub App. */
const AUTHORIZATION_TTL_MS = 10 * 60 * 1000;
/** Refresh an access token this long before it expires. */
const REFRESH_EARLY_MS = 5 * 60 * 1000;
/** How long one request may take to refresh a token before another may try. */
const REFRESH_LOCK_MS = 15 * 1000;
/** How often, and how many times, the other requests look for the new token. */
const REFRESH_POLL_MS = 250;
const REFRESH_POLLS = 20;
const LAPSED = "The GitHub connection has lapsed; connect GitHub again in Settings";

const text = (value) => (typeof value === "string" ? value.trim() : "");

/** What seals a tracker's token: its owner and source, so a row can't move. */
const context = (owner, source) => `issue-source:${owner}:${source}`;

/**
 * A signed-in user's issue tracker settings, for `createCloudHandler`:
 *
 * - `GET /v1/issue-sources`: each saved tracker's `{ source, config,
 *   connection, hasSecret, lapsed, updatedAt }`, never its token.
 * - `PUT /v1/issue-sources/:source` `{ config, secret? }`: save a tracker.
 *   Without `secret`, the saved token stays.
 * - `DELETE /v1/issue-sources/:source`: disconnect it.
 * - `GET /v1/issue-sources/github/connect`: whether GitHub can be connected
 *   with the GitHub App, `{ available, installUrl? }`.
 * - `POST /v1/issue-sources/github/connect`: start doing so: `{ url }` to
 *   send the user to.
 * - `POST /v1/issue-sources/github/callback` `{ code, state }`: finish it:
 *   `{ installUrl? }`, set when the app isn't installed anywhere yet.
 * - `GET /v1/issue-sources/credentials`: `{ source, config, connection,
 *   secret, error? }` with the tokens, for the UI's server to call the trackers. The UI's `/api`
 *   proxy doesn't forward any `/v1/issue-sources` path, so the browser never
 *   gets them.
 *
 * Only a signed-in user (a session cookie) reaches it. Tokens are sealed
 * with AES-GCM, with the key from `RUNNER_SECRET_KEY`, or `SESSION_SECRET`.
 */
const createIssueSources = ({
  env,
  db,
  now,
  HttpError,
  json,
  readJson,
  fetch,
  githubUrl,
  onError,
}) => {
  const githubApp = createGithubApp({ env, now, fetch, githubUrl });
  let keyPromise;
  const key = () => {
    const secret = env.RUNNER_SECRET_KEY || env.SESSION_SECRET;
    if (typeof secret !== "string" || secret === "") {
      throw new HttpError(501, "Issue tracker secrets are not configured");
    }
    keyPromise ??= secretKey(secret);
    return keyPromise;
  };

  const field = (config, name, { required = false, pattern, hint } = {}) => {
    const value = text(config?.[name]);
    if (value.length > MAX_FIELD_LENGTH) {
      throw new HttpError(400, `${name} is too long`);
    }
    if (required && value === "") {
      throw new HttpError(400, `${name} is required`);
    }
    if (value !== "" && pattern !== undefined && !pattern.test(value)) {
      throw new HttpError(400, hint ?? `${name} is not valid`);
    }
    return value;
  };

  /** Each source's config from a `PUT` body, without blank optional fields. */
  const validators = {
    github: (config) => {
      const repositories = field(config, "repositories", {
        required: true,
        pattern: /^[\w.-]+\/[\w.-]+(\s*,\s*[\w.-]+\/[\w.-]+)*$/,
        hint: "repositories must be owner/name, separated by commas",
      });
      return { repositories };
    },
    linear: (config) => {
      const team = field(config, "team");
      const project = field(config, "project");
      return { ...(team === "" ? {} : { team }), ...(project === "" ? {} : { project }) };
    },
    jira: (config) => {
      const rawBaseUrl = field(config, "baseUrl", { required: true });
      let site;
      try {
        site = new URL(rawBaseUrl);
      } catch {
        site = undefined;
      }
      if (
        site?.protocol !== "https:" ||
        site.username !== "" ||
        site.password !== "" ||
        site.search !== "" ||
        site.hash !== "" ||
        /\s/.test(rawBaseUrl)
      ) {
        throw new HttpError(400, "baseUrl must be your Jira site's https URL");
      }
      const baseUrl = rawBaseUrl.replace(/\/+$/, "");
      const email = field(config, "email", {
        required: true,
        pattern: /^[^\s@]+@[^\s@]+$/,
        hint: "email must be an email address",
      });
      const project = field(config, "project");
      const jql = field(config, "jql");
      return {
        baseUrl,
        email,
        ...(project === "" ? {} : { project }),
        ...(jql === "" ? {} : { jql }),
      };
    },
  };

  const summary = (row) => ({
    source: row.source,
    config: JSON.parse(row.config),
    connection: row.connection,
    hasSecret: row.secret !== "",
    lapsed: row.lapsed_at !== null,
    updatedAt: new Date(row.updated_at).toISOString(),
  });

  const find = (owner, source) =>
    db
      .prepare("SELECT * FROM issue_sources WHERE owner = ? AND source = ?")
      .bind(owner, source)
      .first();

  /** Save a tracker, replacing the one there, and answer its row. */
  const store = async ({ owner, source, config, secret, connection, expiresAt = null }) => {
    await db
      .prepare(
        `INSERT INTO issue_sources (owner, source, config, secret, connection, expires_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (owner, source) DO UPDATE SET
           config = excluded.config, secret = excluded.secret, connection = excluded.connection,
           expires_at = excluded.expires_at, updated_at = excluded.updated_at,
           refreshing_until = NULL, lapsed_at = NULL`
      )
      .bind(owner, source, JSON.stringify(config), secret, connection, expiresAt, now())
      .run();
    return find(owner, source);
  };

  const rows = async (owner) =>
    (
      await db
        .prepare("SELECT * FROM issue_sources WHERE owner = ? ORDER BY source")
        .bind(owner)
        .all()
    ).results;

  const save = async (who, source, request) => {
    const body = await readJson(request);
    const config = validators[source](body?.config ?? {});
    const secret = body?.secret === undefined || body?.secret === null ? "" : text(body.secret);
    if (secret.length > MAX_SECRET_LENGTH) {
      throw new HttpError(400, "The token is too long");
    }
    const existing = await find(who.owner, source);
    // The app's token can't be edited: a pasted one replaces it.
    if (secret === "" && existing?.connection !== "token") {
      throw new HttpError(400, "Add the tracker's token");
    }
    const sealed =
      secret === ""
        ? existing.secret
        : await encryptSecret(await key(), context(who.owner, source), secret);
    const row = await store({
      owner: who.owner,
      source,
      config,
      secret: sealed,
      connection: "token",
    });
    await revoke(existing);
    return json(summary(row));
  };

  // The GitHub App's tokens: `secret` seals `{ accessToken, refreshToken? }`.

  const sealTokens = async (owner, { accessToken, refreshToken }) =>
    encryptSecret(
      await key(),
      context(owner, "github"),
      JSON.stringify({ accessToken, refreshToken })
    );

  const openTokens = async (row) =>
    JSON.parse(await decryptSecret(await key(), context(row.owner, row.source), row.secret));

  /** Revoke a replaced or removed connection at GitHub; failing keeps nothing from the user. */
  const revoke = async (row) => {
    if (row?.connection !== "app" || row.lapsed_at !== null || githubApp === undefined) {
      return;
    }
    try {
      await githubApp.revoke((await openTokens(row)).accessToken);
    } catch (error) {
      onError?.(error);
    }
  };

  /** The row once the request refreshing its token is done, or as it is after a while. */
  const awaitRefresh = async (row) => {
    let current = row;
    for (let poll = 0; poll < REFRESH_POLLS; poll += 1) {
      await new Promise((resolve) => {
        setTimeout(resolve, REFRESH_POLL_MS);
      });
      current = await find(row.owner, row.source);
      if (current === null || current.secret !== row.secret || current.refreshing_until === null) {
        break;
      }
    }
    return current;
  };

  /**
   * `row` with a current access token. A refresh token works once, so only
   * the request that takes the row's lock spends it; the others wait for the
   * result. Null when the user disconnected meanwhile.
   */
  const refreshed = async (row) => {
    if (
      row.connection !== "app" ||
      row.lapsed_at !== null ||
      row.expires_at === null ||
      row.expires_at - REFRESH_EARLY_MS > now() ||
      githubApp === undefined
    ) {
      return row;
    }
    const at = now();
    const { meta } = await db
      .prepare(
        `UPDATE issue_sources SET refreshing_until = ?
         WHERE owner = ? AND source = ? AND secret = ?
           AND (refreshing_until IS NULL OR refreshing_until <= ?)`
      )
      .bind(at + REFRESH_LOCK_MS, row.owner, row.source, row.secret, at)
      .run();
    if ((meta?.changes ?? 0) === 0) {
      return awaitRefresh(row);
    }
    // Each update only touches the secret this read: the user may have
    // connected again meanwhile.
    try {
      const tokens = await githubApp.refresh((await openTokens(row)).refreshToken);
      await db
        .prepare(
          `UPDATE issue_sources SET secret = ?, expires_at = ?, refreshing_until = NULL
           WHERE owner = ? AND source = ? AND secret = ?`
        )
        .bind(
          await sealTokens(row.owner, tokens),
          tokens.expiresAt,
          row.owner,
          row.source,
          row.secret
        )
        .run();
    } catch (error) {
      onError?.(error);
      await db
        .prepare(
          `UPDATE issue_sources SET refreshing_until = NULL, lapsed_at = ?
           WHERE owner = ? AND source = ? AND secret = ?`
        )
        .bind(error?.refused === true ? now() : null, row.owner, row.source, row.secret)
        .run();
    }
    return find(row.owner, row.source);
  };

  /** A tracker with its token, or with the `error` that keeps it from having one. */
  const credential = async (saved) => {
    const row = await refreshed(saved);
    if (row === null) {
      return undefined;
    }
    const entry = {
      source: row.source,
      config: JSON.parse(row.config),
      connection: row.connection,
    };
    if (row.connection !== "app") {
      const secret = await decryptSecret(await key(), context(row.owner, row.source), row.secret);
      return { ...entry, secret };
    }
    if (row.lapsed_at !== null) {
      return { ...entry, secret: "", error: LAPSED };
    }
    if (row.expires_at !== null && row.expires_at <= now()) {
      return { ...entry, secret: "", error: "GitHub didn't renew the connection; try again" };
    }
    return { ...entry, secret: (await openTokens(row)).accessToken };
  };

  const credentials = async (who) =>
    json(
      (await Promise.all((await rows(who.owner)).map(credential))).filter(
        (entry) => entry !== undefined
      )
    );

  const requireGithubApp = () => {
    if (githubApp === undefined) {
      throw new HttpError(501, "Connecting GitHub is not configured on this server");
    }
    return githubApp;
  };

  const startGithub = async (who) => {
    const app = requireGithubApp();
    const state = randomToken();
    await db.batch([
      db.prepare("DELETE FROM github_authorizations WHERE expires_at <= ?").bind(now()),
      db
        .prepare("INSERT INTO github_authorizations (hash, owner, expires_at) VALUES (?, ?, ?)")
        .bind(await sha256(state), who.owner, now() + AUTHORIZATION_TTL_MS),
    ]);
    return json({ url: app.authorizeUrl(state) });
  };

  const finishGithub = async (who, request) => {
    const app = requireGithubApp();
    const body = await readJson(request);
    const code = text(body?.code);
    const state = text(body?.state);
    // Only the user who started it, once: nobody can be made to connect
    // someone else's GitHub account.
    const { meta } = await db
      .prepare("DELETE FROM github_authorizations WHERE hash = ? AND owner = ? AND expires_at > ?")
      .bind(await sha256(state), who.owner, now())
      .run();
    if ((meta?.changes ?? 0) === 0 || code === "") {
      throw new HttpError(400, "Connecting GitHub expired; try again");
    }
    let tokens;
    let installed;
    try {
      tokens = await app.exchange(code);
      installed = await app.isInstalled(tokens.accessToken);
    } catch (error) {
      onError?.(error);
      throw new HttpError(502, `Could not connect GitHub: ${error.message}`);
    }
    await store({
      owner: who.owner,
      source: "github",
      config: {},
      secret: await sealTokens(who.owner, tokens),
      connection: "app",
      expiresAt: tokens.expiresAt,
    });
    return json(installed ? {} : { installUrl: app.installUrl });
  };

  const githubApi = (who, request, action) => {
    const route = `${request.method} ${action}`;
    if (route === "GET connect") {
      return json(
        githubApp === undefined
          ? { available: false }
          : { available: true, installUrl: githubApp.installUrl }
      );
    }
    if (route === "POST connect") {
      return startGithub(who);
    }
    if (route === "POST callback") {
      return finishGithub(who, request);
    }
    throw new HttpError(404, "Not found");
  };

  const issueSourcesApi = async (who, request, url) => {
    if (who.kind !== "user") {
      throw new HttpError(403, "Sign in to manage issue trackers");
    }
    const [, , source, ...rest] = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (source === "github" && rest.length === 1) {
      return githubApi(who, request, rest[0]);
    }
    if (rest.length > 0) {
      throw new HttpError(404, "Not found");
    }
    if (source === undefined && request.method === "GET") {
      return json((await rows(who.owner)).map(summary));
    }
    if (source === "credentials" && request.method === "GET") {
      return credentials(who);
    }
    if (source === undefined || !ISSUE_SOURCES.includes(source)) {
      throw new HttpError(404, `source must be one of ${ISSUE_SOURCES.join(", ")}`);
    }
    if (request.method === "PUT") {
      return save(who, source, request);
    }
    if (request.method === "DELETE") {
      const existing = await find(who.owner, source);
      await db
        .prepare("DELETE FROM issue_sources WHERE owner = ? AND source = ?")
        .bind(who.owner, source)
        .run();
      await revoke(existing);
      return json({ source, deleted: true });
    }
    throw new HttpError(405, "method not allowed");
  };

  return { issueSourcesApi };
};

export { ISSUE_SOURCES, createIssueSources };
