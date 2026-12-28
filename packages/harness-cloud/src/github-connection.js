import { randomToken, sha256 } from "./auth.js";
import { decryptSecret, encryptSecret } from "./runners.js";

/** How long the user has to authorize the GitHub App. */
const AUTHORIZATION_TTL_MS = 10 * 60 * 1000;
/** Refresh an access token this long before it expires. */
const REFRESH_EARLY_MS = 5 * 60 * 1000;
/** How long one request may take to refresh a token before another may try. */
const REFRESH_LOCK_MS = 15 * 1000;
/** How often, and how many times, the other requests look for the new token. */
const REFRESH_POLL_MS = 250;
const REFRESH_POLLS = 20;

const text = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * Users' connections to one GitHub App (`app`, from `github-app.js`, or
 * undefined when it isn't configured): the authorization, and the tokens'
 * sealing, renewal and revocation. `table` keeps them, with `owner`, `secret`,
 * `expires_at`, `refreshing_until` and `lapsed_at` columns; `find(owner)`
 * reads a user's row and `save(owner, { secret, expiresAt })` replaces it.
 * `context(owner)` is what seals the tokens, `key()` answers the AES-GCM key,
 * and `lapsed` is the error of a connection GitHub no longer accepts.
 */
const createGithubConnection = ({
  app,
  db,
  table,
  find,
  save,
  context,
  key,
  lapsed,
  now,
  HttpError,
  json,
  readJson,
  onError,
}) => {
  const requireApp = () => {
    if (app === undefined) {
      throw new HttpError(501, "Connecting GitHub is not configured on this server");
    }
    return app;
  };

  /** What is stored of a `state`; another app's connection can't finish it. */
  const stateHash = (state) => sha256(`${table}:${state}`);

  const seal = async (owner, { accessToken, refreshToken }) =>
    encryptSecret(await key(), context(owner), JSON.stringify({ accessToken, refreshToken }));

  const open = async (row) =>
    JSON.parse(await decryptSecret(await key(), context(row.owner), row.secret));

  const availability = () =>
    json(
      app === undefined ? { available: false } : { available: true, installUrl: app.installUrl }
    );

  const start = async (who) => {
    const { authorizeUrl } = requireApp();
    const state = randomToken();
    await db.batch([
      db.prepare("DELETE FROM github_authorizations WHERE expires_at <= ?").bind(now()),
      db
        .prepare("INSERT INTO github_authorizations (hash, owner, expires_at) VALUES (?, ?, ?)")
        .bind(await stateHash(state), who.owner, now() + AUTHORIZATION_TTL_MS),
    ]);
    return json({ url: authorizeUrl(state) });
  };

  const finish = async (who, request) => {
    const { exchange, isInstalled, installUrl } = requireApp();
    const body = await readJson(request);
    const code = text(body?.code);
    const state = text(body?.state);
    // Only the user who started it, once: nobody can be made to connect
    // someone else's GitHub account.
    const { meta } = await db
      .prepare("DELETE FROM github_authorizations WHERE hash = ? AND owner = ? AND expires_at > ?")
      .bind(await stateHash(state), who.owner, now())
      .run();
    if ((meta?.changes ?? 0) === 0 || code === "") {
      throw new HttpError(400, "Connecting GitHub expired; try again");
    }
    let tokens;
    let installed;
    try {
      tokens = await exchange(code);
      installed = await isInstalled(tokens.accessToken);
    } catch (error) {
      onError?.(error);
      throw new HttpError(502, `Could not connect GitHub: ${error.message}`);
    }
    await save(who.owner, {
      secret: await seal(who.owner, tokens),
      expiresAt: tokens.expiresAt,
    });
    return json(installed ? {} : { installUrl });
  };

  /** Revoke a replaced or removed connection at GitHub; failing keeps nothing from the user. */
  const revoke = async (row) => {
    if (row.lapsed_at !== null || app === undefined) {
      return;
    }
    try {
      await app.revoke((await open(row)).accessToken);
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
      current = await find(row.owner);
      if (current === null || current.secret !== row.secret || current.refreshing_until === null) {
        break;
      }
    }
    return current;
  };

  /**
   * End a refresh of `row` without a new token. Like every update here, it
   * only touches the secret it read (sealed with a random IV, so unique):
   * the user may have connected again meanwhile.
   */
  const release = (row, lapsedAt) =>
    db
      .prepare(
        `UPDATE ${table} SET refreshing_until = NULL, lapsed_at = ? WHERE owner = ? AND secret = ?`
      )
      .bind(lapsedAt, row.owner, row.secret)
      .run();

  /**
   * `row` with a current access token. A refresh token works once, so only
   * the request that takes the row's lock spends it; the others wait for the
   * result. Null when the user disconnected meanwhile.
   */
  const refreshed = async (row) => {
    if (
      row.lapsed_at !== null ||
      row.expires_at === null ||
      row.expires_at - REFRESH_EARLY_MS > now() ||
      app === undefined
    ) {
      return row;
    }
    const at = now();
    const { meta } = await db
      .prepare(
        `UPDATE ${table} SET refreshing_until = ?
         WHERE owner = ? AND secret = ? AND (refreshing_until IS NULL OR refreshing_until <= ?)`
      )
      .bind(at + REFRESH_LOCK_MS, row.owner, row.secret, at)
      .run();
    if ((meta?.changes ?? 0) === 0) {
      return awaitRefresh(row);
    }
    try {
      const tokens = await app.refresh((await open(row)).refreshToken);
      await db
        .prepare(
          `UPDATE ${table} SET secret = ?, expires_at = ?, refreshing_until = NULL
           WHERE owner = ? AND secret = ?`
        )
        .bind(await seal(row.owner, tokens), tokens.expiresAt, row.owner, row.secret)
        .run();
    } catch (error) {
      onError?.(error);
      await release(row, error?.refused === true ? now() : null);
    }
    return find(row.owner);
  };

  /**
   * `row`'s access token as `{ row, secret }`, or `{ row, secret: "", error }`
   * with what keeps it from having one; undefined when the user
   * disconnected meanwhile.
   */
  const credential = async (saved) => {
    const row = await refreshed(saved);
    if (row === null) {
      return undefined;
    }
    if (row.lapsed_at !== null) {
      return { row, secret: "", error: lapsed };
    }
    if (row.expires_at !== null && row.expires_at <= now()) {
      return { row, secret: "", error: "GitHub didn't renew the connection; try again" };
    }
    return { row, secret: (await open(row)).accessToken };
  };

  return {
    availability,
    start,
    finish,
    revoke,
    credential,
    /** Mark `row` as refused by GitHub, until the user connects again. */
    lapse: (row) => release(row, now()),
  };
};

export { createGithubConnection };
