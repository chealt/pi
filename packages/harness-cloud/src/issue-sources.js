import { createGithubApp } from "./github-app.js";
import { createGithubConnection } from "./github-connection.js";
import { decryptSecret, encryptSecret, secretKey } from "./runners.js";

/** The issue trackers a user can connect (README: Issue trackers). */
const ISSUE_SOURCES = Object.freeze(["github", "linear", "jira"]);
const MAX_FIELD_LENGTH = 1000;
const MAX_SECRET_LENGTH = 4000;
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
      if (
        repositories.split(",").some((entry) => {
          const parts = entry.trim().split("/");
          return parts.some((part) => part === "." || part === "..");
        })
      ) {
        throw new HttpError(400, "repositories must be owner/name, separated by commas");
      }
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

  /** The GitHub App's connections: rows whose `connection` is `app`. */
  const github = createGithubConnection({
    app: createGithubApp({
      clientId: env.GITHUB_APP_CLIENT_ID,
      slug: env.GITHUB_APP_SLUG,
      clientSecret: env.GITHUB_APP_CLIENT_SECRET,
      uiOrigin: env.UI_ORIGIN,
      callbackPath: "/auth/github/callback",
      now,
      fetch,
      githubUrl,
    }),
    db,
    table: "issue_sources",
    find: (owner) => find(owner, "github"),
    save: (owner, { secret, expiresAt }) =>
      store({ owner, source: "github", config: {}, secret, connection: "app", expiresAt }),
    context: (owner) => context(owner, "github"),
    key,
    lapsed: LAPSED,
    now,
    HttpError,
    json,
    readJson,
    onError,
  });

  /** Revoke a replaced or removed tracker's token, when it is the app's. */
  const revoke = async (row) => {
    if (row?.connection === "app") {
      await github.revoke(row);
    }
  };

  /** A tracker with its token, or with the `error` that keeps it from having one. */
  const credential = async (row) => {
    const entry = {
      source: row.source,
      config: JSON.parse(row.config),
      connection: row.connection,
    };
    if (row.connection !== "app") {
      const secret = await decryptSecret(await key(), context(row.owner, row.source), row.secret);
      return { ...entry, secret };
    }
    const found = await github.credential(row);
    if (found === undefined) {
      return undefined;
    }
    const { secret, error } = found;
    return { ...entry, secret, ...(error === undefined ? {} : { error }) };
  };

  const credentials = async (who) =>
    json(
      (await Promise.all((await rows(who.owner)).map(credential))).filter(
        (entry) => entry !== undefined
      )
    );

  const githubApi = (who, request, action) => {
    const route = `${request.method} ${action}`;
    if (route === "GET connect") {
      return github.availability();
    }
    if (route === "POST connect") {
      return github.start(who);
    }
    if (route === "POST callback") {
      return github.finish(who, request);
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
