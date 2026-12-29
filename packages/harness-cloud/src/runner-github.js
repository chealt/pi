import { createGithubApp } from "./github-app.js";
import { createGithubConnection } from "./github-connection.js";
import { secretKey } from "./runners.js";

const TABLE = "runner_github_connections";
const LAPSED = "The GitHub connection has lapsed; connect GitHub again on the Runners page";
const MISSING = "GitHub is not connected; connect it on the Runners page";

/**
 * The GitHub connection that starts GitHub Actions runners (README:
 * Connecting GitHub for runners), for `createRunners`. It has a GitHub App of
 * its own, which may write Actions, repository contents, pull requests,
 * secrets and workflows, so connecting an issue tracker never grants that:
 *
 * - `GET /v1/runners/github/connect`: `{ available, connected, lapsed,
 *   installUrl? }`.
 * - `POST /v1/runners/github/connect`: `{ url }` to send the user to.
 * - `POST /v1/runners/github/callback` `{ code, state }`: finish it:
 *   `{ installUrl? }`, set when the app isn't installed anywhere yet.
 * - `DELETE /v1/runners/github/connect`: disconnect it.
 * - `GET /v1/runners/github/repositories`: `{ repositories }`, the
 *   `owner/name` of those a runner can be added for.
 *
 * Only a signed-in user (a session cookie) reaches them, and none answers
 * the token.
 */
const createRunnerGithub = ({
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
  const app = createGithubApp({
    clientId: env.GITHUB_RUNNER_APP_CLIENT_ID,
    slug: env.GITHUB_RUNNER_APP_SLUG,
    clientSecret: env.GITHUB_RUNNER_APP_CLIENT_SECRET,
    uiOrigin: env.UI_ORIGIN,
    callbackPath: "/auth/github/runners/callback",
    now,
    fetch,
    githubUrl,
  });

  let keyPromise;
  const key = () => {
    const secret = env.RUNNER_SECRET_KEY || env.SESSION_SECRET;
    if (typeof secret !== "string" || secret === "") {
      throw new HttpError(501, "Runner secrets are not configured");
    }
    keyPromise ??= secretKey(secret);
    return keyPromise;
  };

  const find = (owner) => db.prepare(`SELECT * FROM ${TABLE} WHERE owner = ?`).bind(owner).first();

  const save = (owner, { secret, expiresAt }) =>
    db
      .prepare(
        `INSERT INTO ${TABLE} (owner, secret, expires_at, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (owner) DO UPDATE SET
           secret = excluded.secret, expires_at = excluded.expires_at,
           updated_at = excluded.updated_at, refreshing_until = NULL, lapsed_at = NULL`
      )
      .bind(owner, secret, expiresAt, now())
      .run();

  const connection = createGithubConnection({
    app,
    db,
    table: TABLE,
    find,
    save,
    context: (owner) => `runner-github:${owner}`,
    key,
    lapsed: LAPSED,
    now,
    HttpError,
    json,
    readJson,
    onError,
  });

  /** Why `owner`'s connection can't start a job, or undefined. */
  const unavailable = async (owner) => {
    const row = app === undefined ? null : await find(owner);
    if (row === null) {
      return MISSING;
    }
    return row.lapsed_at === null ? undefined : LAPSED;
  };

  /**
   * Call `use` with `owner`'s access token. Throws when there is none, and
   * lapses the connection when `use` throws a `refused` error: the user
   * withdrew it at GitHub.
   */
  const withToken = async (owner, use) => {
    const saved = app === undefined ? null : await find(owner);
    const found = saved === null ? undefined : await connection.credential(saved);
    if (found === undefined) {
      throw new Error(MISSING);
    }
    if (found.error !== undefined) {
      throw new Error(found.error);
    }
    try {
      return await use(found.secret);
    } catch (error) {
      if (error?.refused === true) {
        await connection.lapse(found.row);
      }
      throw error;
    }
  };

  const api = async (who, request, action) => {
    if (who.kind !== "user") {
      throw new HttpError(403, "Sign in to connect GitHub");
    }
    const route = `${request.method} ${action}`;
    if (route === "GET connect") {
      const row = await find(who.owner);
      return json({
        ...(app === undefined
          ? { available: false }
          : { available: true, installUrl: app.installUrl }),
        connected: app !== undefined && row !== null && row.lapsed_at === null,
        lapsed: app !== undefined && row !== null && row.lapsed_at !== null,
      });
    }
    if (route === "POST connect") {
      return connection.start(who);
    }
    if (route === "POST callback") {
      return connection.finish(who, request);
    }
    if (route === "DELETE connect") {
      const row = await find(who.owner);
      await db.prepare(`DELETE FROM ${TABLE} WHERE owner = ?`).bind(who.owner).run();
      if (row !== null) {
        await connection.revoke(row);
      }
      return json({ deleted: true });
    }
    if (route === "GET repositories") {
      try {
        return json({ repositories: await withToken(who.owner, app?.repositories) });
      } catch (error) {
        onError?.(error);
        throw new HttpError(502, `Could not list your repositories: ${error.message}`);
      }
    }
    throw new HttpError(404, "Not found");
  };

  return { api, unavailable, withToken };
};

export { createRunnerGithub };
