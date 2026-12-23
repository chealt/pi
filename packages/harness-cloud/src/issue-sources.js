import { decryptSecret, encryptSecret, secretKey } from "./runners.js";

/** The issue trackers a user can connect (README: Issue trackers). */
const ISSUE_SOURCES = Object.freeze(["github", "linear", "jira"]);
const MAX_FIELD_LENGTH = 1000;
const MAX_SECRET_LENGTH = 4000;

const text = (value) => (typeof value === "string" ? value.trim() : "");

/** What seals a tracker's token: its owner and source, so a row can't move. */
const context = (owner, source) => `issue-source:${owner}:${source}`;

/**
 * A signed-in user's issue tracker settings, for `createCloudHandler`:
 *
 * - `GET /v1/issue-sources`: each saved tracker's `{ source, config,
 *   hasSecret, updatedAt }`, never its token.
 * - `PUT /v1/issue-sources/:source` `{ config, secret? }`: save a tracker.
 *   Without `secret`, the saved token stays.
 * - `DELETE /v1/issue-sources/:source`: disconnect it.
 * - `GET /v1/issue-sources/credentials`: `{ source, config, secret }` with
 *   the tokens, for the UI's server to call the trackers. The UI's `/api`
 *   proxy doesn't forward any `/v1/issue-sources` path, so the browser never
 *   gets them.
 *
 * Only a signed-in user (a session cookie) reaches it. Tokens are sealed
 * with AES-GCM, with the key from `RUNNER_SECRET_KEY`, or `SESSION_SECRET`.
 */
const createIssueSources = ({ env, db, now, HttpError, json, readJson }) => {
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
    hasSecret: row.secret !== "",
    updatedAt: new Date(row.updated_at).toISOString(),
  });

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
    const existing = await db
      .prepare("SELECT secret FROM issue_sources WHERE owner = ? AND source = ?")
      .bind(who.owner, source)
      .first();
    if (secret === "" && existing === null) {
      throw new HttpError(400, "Add the tracker's token");
    }
    const sealed =
      secret === ""
        ? existing.secret
        : await encryptSecret(await key(), context(who.owner, source), secret);
    const at = now();
    await db
      .prepare(
        `INSERT INTO issue_sources (owner, source, config, secret, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (owner, source) DO UPDATE SET
           config = excluded.config, secret = excluded.secret, updated_at = excluded.updated_at`
      )
      .bind(who.owner, source, JSON.stringify(config), sealed, at)
      .run();
    return json(
      summary({ source, config: JSON.stringify(config), secret: sealed, updated_at: at })
    );
  };

  const credentials = async (who) => {
    const sealedKey = await key();
    return json(
      await Promise.all(
        (await rows(who.owner)).map(async (row) => ({
          source: row.source,
          config: JSON.parse(row.config),
          secret: await decryptSecret(sealedKey, context(who.owner, row.source), row.secret),
        }))
      )
    );
  };

  const issueSourcesApi = async (who, request, url) => {
    if (who.kind !== "user") {
      throw new HttpError(403, "Sign in to manage issue trackers");
    }
    const [, , source, ...rest] = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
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
      await db
        .prepare("DELETE FROM issue_sources WHERE owner = ? AND source = ?")
        .bind(who.owner, source)
        .run();
      return json({ source, deleted: true });
    }
    throw new HttpError(405, "method not allowed");
  };

  return { issueSourcesApi };
};

export { ISSUE_SOURCES, createIssueSources };
