import { SESSION_ID_PATTERN } from "@chealt/harness-store/interface";
import { uncommittedCodeWarning } from "@chealt/harness-sync/protocol";
import { randomToken } from "./auth.js";

/** Where a session can continue (README: Runners and jobs). */
const RUNNER_KINDS = Object.freeze(["device", "github", "bitbucket", "cloudflare"]);
/** Kinds that claim their jobs with a `runner` API token of their own. */
const TOKEN_KINDS = Object.freeze(["github", "bitbucket", "cloudflare"]);
/** The CI secret or variable a CI runner's API token goes in. */
const RUNNER_TOKEN_SECRET = "CHEALT_SYNC_TOKEN";
/** The Worker secret a cloudflare runner's API token goes in (harness-store-do). */
const WORKER_TOKEN_SECRET = "HARNESS_RUNNER_TOKEN";
const JOB_STATES = Object.freeze([
  "queued",
  "dispatched",
  "claimed",
  "running",
  "done",
  "failed",
  "expired",
]);
/** States of a job that has not finished, so holds or waits for the session. */
const OPEN_STATES = Object.freeze(["queued", "dispatched", "claimed", "running"]);
/** A lease the runner doesn't renew within this lapses and releases the session. */
const LEASE_TTL_MS = 90 * 1000;
/** How often runners renew their lease, well within `LEASE_TTL_MS`. */
const HEARTBEAT_SECONDS = 30;
/** How often a device daemon reports its presence (README: Device presence). */
const PRESENCE_HEARTBEAT_SECONDS = 15;
/** A device whose daemon hasn't reported within this is offline (asleep, unreachable). */
const PRESENCE_TTL_MS = 45 * 1000;
/** How long a runner's health check counts. */
const HEALTH_TTL_MS = 30 * 1000;
const MAX_REPOSITORIES = 200;
const MAX_PATH_LENGTH = 1000;
/** How much of a provider token the user sees, and how long one must be to show it. */
const HINT_LENGTH = 4;
const MIN_HINTED_LENGTH = 12;
const MAX_LABEL_LENGTH = 99;
const MAX_PROMPT_LENGTH = 100_000;
/** The provider token columns of a runner on its owner's GitHub connection. */
const APP_SECRET = Object.freeze({
  secret: null,
  secret_hint: null,
  secret_expires_at: null,
  connection: "app",
});

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const toBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** The AES-GCM key for runner (and issue tracker) secrets, derived from `secret` with HKDF. */
const secretKey = async (secret) => {
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("chealt-runner-secrets"),
      info: encoder.encode("v1"),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
};

/** `v1.<iv>.<ciphertext>`, bound to `runnerId` (any context string, e.g. a runner id). */
const encryptSecret = async (key, runnerId, plaintext) => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(runnerId) },
    key,
    encoder.encode(plaintext)
  );
  return `v1.${toBase64(iv)}.${toBase64(ciphertext)}`;
};

const decryptSecret = async (key, runnerId, sealed) => {
  const [version, iv, ciphertext] = String(sealed).split(".");
  if (version !== "v1") {
    throw new Error(`Unknown runner secret version ${version}`);
  }
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(iv), additionalData: encoder.encode(runnerId) },
    key,
    fromBase64(ciphertext)
  );
  return decoder.decode(plaintext);
};

const text = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * A git remote as `host/path`, so `git@github.com:a/b.git` and
 * `https://github.com/a/b` match; `undefined` for an empty one.
 */
const normalizeRemote = (remote) => {
  const value = text(remote);
  if (value === "") {
    return undefined;
  }
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/.exec(value);
  let host;
  let path;
  if (scp !== null && !value.includes("://")) {
    [, host, path] = scp;
  } else {
    try {
      const url = new URL(value);
      host = url.hostname;
      path = url.pathname;
    } catch {
      return value.replace(/\.git$/, "").replace(/\/+$/, "");
    }
  }
  const trimmed = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  return `${host.toLowerCase()}/${trimmed}`;
};

/** The repository of a session's index row: `{ cwd, remote }`. */
const sessionRepository = (row) => {
  let metadata;
  try {
    metadata = row.metadata === null ? undefined : JSON.parse(row.metadata);
  } catch {
    metadata = undefined;
  }
  return {
    cwd: row.cwd ?? undefined,
    remote: normalizeRemote(metadata?.git?.remote),
  };
};

/**
 * The repository of the device's `repositories` that `session` (`{ cwd,
 * remote }`) belongs to: the one with its remote, or, for a session without
 * one, its directory. A session with a remote never matches another remote
 * just because its directory has the same path on the device.
 */
const matchRepository = (repositories, session) => {
  if (session.remote !== undefined) {
    return repositories.find((repository) => repository.remote === session.remote);
  }
  return repositories.find(
    (repository) => session.cwd !== undefined && repository.path === session.cwd
  );
};

/**
 * `uncommittedCodeWarning` for continuing the session of index row `row` on
 * `runner`, or undefined: the device that pushed the session has its files.
 */
const continueWarning = (row, { kind, config }) =>
  kind === "device" && row.token_id !== null && config.tokenId === row.token_id
    ? undefined
    : uncommittedCodeWarning(row.metadata === null ? undefined : JSON.parse(row.metadata));

/**
 * The runners, jobs and session leases API (README: Runners and jobs), for
 * `createCloudHandler`. `dispatchers` maps a runner kind to
 * `({ job, runner, secret }) => Promise`, which starts `chealt-harness
 * continue --job <id>` there; a kind without one leaves its jobs `queued`
 * (a device daemon claims them itself), and a dispatcher that throws fails
 * the job. `verifiers` maps a kind to `({ config, secret }) => Promise`,
 * which throws when the provider refuses the token before the runner is
 * saved or replaced, and may answer `{ expiresAt }`. `healthChecks` maps a
 * kind to `({ config, secret }) => Promise`, which answers why the runner
 * can't take a job now, or undefined. `github` is the GitHub connection of
 * the runners added with `connection: "app"` (`runner-github.js`), and
 * `repositorySetup` (`{ openPullRequest, storeSecret }`) sets up their
 * repositories.
 * `issueToken` issues the API token a CI runner claims its jobs with.
 */
const createRunners = ({
  env,
  db,
  now,
  HttpError,
  json,
  readJson,
  dispatchers = {},
  verifiers = {},
  healthChecks = {},
  repositorySetup,
  github,
  issueToken,
  onError,
}) => {
  let keyPromise;
  const key = () => {
    const secret = env.RUNNER_SECRET_KEY || env.SESSION_SECRET;
    if (typeof secret !== "string" || secret === "") {
      throw new HttpError(501, "Runner secrets are not configured");
    }
    keyPromise ??= secretKey(secret);
    return keyPromise;
  };

  /** Each kind's settings from a `POST /v1/runners` body: `{ config, secret }`. */
  const validators = {
    device: async (body, who) => {
      const tokenId = text(body.config?.tokenId);
      const token = await db
        .prepare(
          "SELECT id FROM tokens WHERE id = ? AND owner = ? AND kind = 'device' AND revoked_at IS NULL"
        )
        .bind(tokenId, who.owner)
        .first();
      if (token === null) {
        throw new HttpError(400, "config.tokenId must be one of your signed-in devices");
      }
      return { config: { tokenId }, secret: undefined };
    },
    github: async (body) => {
      const repository = text(body.config?.repository);
      const workflow = text(body.config?.workflow);
      const parts = repository.split("/");
      if (
        parts.length !== 2 ||
        parts.some((part) => part === "." || part === ".." || !/^[\w.-]+$/.test(part)) ||
        !/^[\w.-]+\.ya?ml$/.test(workflow)
      ) {
        throw new HttpError(400, "expected config { repository: owner/name, workflow, ref? }");
      }
      const ref = text(body.config?.ref);
      return {
        config: { repository, workflow, ...(ref === "" ? {} : { ref }) },
        secret: text(body.secret),
      };
    },
    bitbucket: async (body) => {
      const workspace = text(body.config?.workspace);
      const repository = text(body.config?.repository);
      const pipeline = text(body.config?.pipeline);
      if (workspace === "" || repository === "" || pipeline === "") {
        throw new HttpError(400, "expected config { workspace, repository, pipeline, ref? }");
      }
      const ref = text(body.config?.ref);
      return {
        config: { workspace, repository, pipeline, ...(ref === "" ? {} : { ref }) },
        secret: text(body.secret),
      };
    },
    cloudflare: async (body) => {
      const raw = text(body.config?.url);
      let url;
      try {
        url = new URL(raw);
      } catch {
        url = undefined;
      }
      if (url?.protocol !== "https:" || url.username !== "" || url.password !== "") {
        throw new HttpError(400, "expected config { url } with an https Worker URL");
      }
      if (url.search !== "" || url.hash !== "") {
        throw new HttpError(400, "config.url takes no query or fragment");
      }
      return {
        config: { url: `${url.origin}${url.pathname.replace(/\/+$/, "")}` },
        secret: text(body.secret),
      };
    },
  };

  /**
   * Whether a device runner can run now, and why not: `{ reason?,
   * lastSeenAt?, host? }`. `presence` is its `device_presence` row, and
   * `session` (`{ cwd, remote }`) the session to continue, if any.
   */
  const deviceAvailability = (config, { revokedTokens, presence, session }) => {
    if (revokedTokens.has(config.tokenId)) {
      return { reason: "The device was signed out" };
    }
    const row = presence.get(config.tokenId);
    if (row === undefined) {
      return { reason: "The device isn't running chealt-harness daemon" };
    }
    const seen = {
      lastSeenAt: new Date(row.seen_at).toISOString(),
      ...(row.host === null ? {} : { host: row.host }),
    };
    if (row.stopped_at !== null) {
      return { ...seen, reason: "The device's daemon stopped" };
    }
    if (now() - row.seen_at > PRESENCE_TTL_MS) {
      return { ...seen, reason: "The device is offline or asleep" };
    }
    if (session !== undefined) {
      const repositories = JSON.parse(row.repositories);
      if (matchRepository(repositories, session) === undefined) {
        return { ...seen, reason: "The repository is not on this device" };
      }
    }
    return seen;
  };

  const runnerSummary = (row, context = {}) => {
    const config = JSON.parse(row.config);
    const availability =
      row.kind === "device"
        ? deviceAvailability(config, {
            revokedTokens: context.revokedTokens ?? new Set(),
            presence: context.presence ?? new Map(),
            session: context.session,
          })
        : {};
    const tokenRevoked =
      typeof row.token_id === "string" &&
      row.token_id !== "" &&
      (context.revokedTokens ?? new Set()).has(row.token_id);
    const { reason, ...details } = tokenRevoked
      ? { reason: "The runner's API token was revoked" }
      : row.secret_refused_at
        ? { reason: "Its access token was refused; replace it" }
        : row.secret_expires_at && row.secret_expires_at <= now()
          ? { reason: "Its access token expired; replace it" }
          : row.health_reason
            ? { reason: row.health_reason }
            : row.connection === "app" && context.githubReason !== undefined
              ? { reason: context.githubReason }
              : row.setup_pull_request
                ? { reason: "Merge the pull request that adds its workflow" }
                : availability;
    return {
      id: row.id,
      kind: row.kind,
      label: row.label,
      config,
      connection: row.connection,
      hasSecret: row.secret !== null,
      ...(row.setup_pull_request ? { pullRequest: row.setup_pull_request } : {}),
      ...(row.secret_hint ? { secretHint: row.secret_hint } : {}),
      ...(row.secret_expires_at
        ? { secretExpiresAt: new Date(row.secret_expires_at).toISOString() }
        : {}),
      createdAt: new Date(row.created_at).toISOString(),
      available: reason === undefined,
      ...(reason === undefined ? {} : { reason }),
      ...details,
    };
  };

  /**
   * `row`, without its setup pull request once the workflow is on the default
   * branch; it asks GitHub at most every `HEALTH_TTL_MS`.
   */
  const checkSetup = async (row) => {
    const at = now();
    if (at - (row.health_checked_at ?? 0) < HEALTH_TTL_MS) {
      return row;
    }
    let pullRequest = null;
    try {
      const config = JSON.parse(row.config);
      await github.withToken(row.owner, (secret) => verifiers.github?.({ config, secret }));
    } catch {
      pullRequest = row.setup_pull_request;
    }
    // Not over a change of the runner's connection meanwhile.
    await db
      .prepare(
        "UPDATE runners SET health_checked_at = ?, setup_pull_request = ? WHERE id = ? AND setup_pull_request = ?"
      )
      .bind(at, pullRequest, row.id, row.setup_pull_request)
      .run();
    return { ...row, health_checked_at: at, setup_pull_request: pullRequest };
  };

  /**
   * `row` with a health check at most `HEALTH_TTL_MS` old, for the kinds
   * that have one.
   */
  const checkHealth = async (row) => {
    if (row.setup_pull_request) {
      return checkSetup(row);
    }
    const check = healthChecks[row.kind];
    const at = now();
    if (check === undefined || at - (row.health_checked_at ?? 0) < HEALTH_TTL_MS) {
      return row;
    }
    const secret = await decryptSecret(await key(), row.id, row.secret);
    const reason = (await check({ config: JSON.parse(row.config), secret })) ?? null;
    // Not over the result of a token replaced meanwhile.
    await db
      .prepare(
        "UPDATE runners SET health_checked_at = ?, health_reason = ? WHERE id = ? AND secret = ?"
      )
      .bind(at, reason, row.id, row.secret)
      .run();
    return { ...row, health_checked_at: at, health_reason: reason };
  };

  /** What `runnerSummary` needs to tell whether `owner`'s runners are available. */
  const availabilityContext = async (owner, session) => {
    const [{ results: revoked }, { results: presence }, githubReason] = await Promise.all([
      db
        .prepare(
          "SELECT id FROM tokens WHERE owner = ? AND kind IN ('device', 'runner') AND revoked_at IS NOT NULL"
        )
        .bind(owner)
        .all(),
      db.prepare("SELECT * FROM device_presence WHERE owner = ?").bind(owner).all(),
      github.unavailable(owner),
    ]);
    return {
      revokedTokens: new Set(revoked.map((row) => row.id)),
      presence: new Map(presence.map((row) => [row.token_id, row])),
      githubReason,
      session,
    };
  };

  const findSession = (owner, sessionId) =>
    db
      .prepare("SELECT id, cwd, metadata, token_id FROM sessions WHERE owner = ? AND id = ?")
      .bind(owner, sessionId)
      .first();

  const jobSummary = (row, lease) => ({
    id: row.id,
    sessionId: row.session_id,
    runnerId: row.runner_id,
    state: row.state,
    ...(row.prompt === null ? {} : { prompt: row.prompt }),
    ...(row.error === null ? {} : { error: row.error }),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    ...(lease === undefined || lease === null
      ? {}
      : { leaseExpiresAt: new Date(lease.expires_at).toISOString() }),
  });

  /** Expire the jobs of lapsed leases, releasing their sessions. */
  const sweep = async () => {
    const at = now();
    await db.batch([
      db
        .prepare(
          `UPDATE jobs SET state = 'expired', error = 'The lease expired', updated_at = ?
           WHERE state IN ('claimed', 'running')
             AND id IN (SELECT job_id FROM session_leases WHERE expires_at <= ?)`
        )
        .bind(at, at),
      db.prepare("DELETE FROM session_leases WHERE expires_at <= ?").bind(at),
    ]);
  };

  /**
   * Refuse a write to session `id` of `owner` by any token but the one
   * holding its lease (a `409 leased`), so only one runner writes to it.
   */
  const assertWriter = async (owner, id, tokenId) => {
    const lease = await db
      .prepare(
        "SELECT job_id, token_id FROM session_leases WHERE owner = ? AND session_id = ? AND expires_at > ?"
      )
      .bind(owner, id, now())
      .first();
    if (lease !== null && lease.token_id !== (tokenId ?? null)) {
      throw new HttpError(409, `Session ${id} is leased to job ${lease.job_id}`, {
        code: "leased",
        jobId: lease.job_id,
      });
    }
  };

  const requireManager = (who, action) => {
    if (who.kind !== "user" && who.kind !== "device") {
      throw new HttpError(403, `Sign in to ${action}`);
    }
  };

  const requirePerson = (who) => {
    if (who.kind !== "user" && who.kind !== "device") {
      throw new HttpError(403, "Only users and their devices manage runners and jobs");
    }
  };

  // Runners.

  /**
   * `GET /v1/runners[?sessionId=]`: with a session, availability is for
   * continuing it, and a runner has the `warning` of doing so there.
   */
  const listRunners = async (who, url) => {
    const sessionId = url.searchParams.get("sessionId");
    let session;
    let row = null;
    if (sessionId !== null) {
      row = await findSession(who.owner, sessionId);
      if (row === null) {
        throw new HttpError(404, `No session ${sessionId}`);
      }
      session = sessionRepository(row);
    }
    const { results } = await db
      .prepare("SELECT * FROM runners WHERE owner = ? ORDER BY created_at")
      .bind(who.owner)
      .all();
    const context = await availabilityContext(who.owner, session);
    const runners = await Promise.all(results.map(checkHealth));
    return json(
      runners.map((runner) => {
        const summary = runnerSummary(runner, context);
        const warning = row === null ? undefined : continueWarning(row, summary);
        return warning === undefined ? summary : { ...summary, warning };
      })
    );
  };

  /**
   * Check a provider token and seal it: the runner's `secret`,
   * `secret_hint` and `secret_expires_at` columns.
   */
  const sealSecret = async ({ id, kind, config, secret }) => {
    if (secret === undefined) {
      return { secret: null, secret_hint: null, secret_expires_at: null };
    }
    if (secret === "") {
      throw new HttpError(400, `A ${kind} runner needs its token as secret`);
    }
    let verified;
    try {
      verified = await verifiers[kind]?.({ config, secret });
    } catch (error) {
      throw new HttpError(
        400,
        `The ${kind} token was refused: ${error instanceof Error ? error.message : String(error)}`,
        { code: "token_refused" }
      );
    }
    return {
      secret: await encryptSecret(await key(), id, secret),
      secret_hint: secret.length < MIN_HINTED_LENGTH ? null : secret.slice(-HINT_LENGTH),
      secret_expires_at: verified?.expiresAt ?? null,
    };
  };

  /** Open the pull request that adds the workflow of `config`: its URL. */
  const openSetup = async (who, config) => {
    try {
      return await github.withToken(who.owner, (secret) =>
        repositorySetup.openPullRequest({ config, secret })
      );
    } catch (error) {
      onError?.(error);
      throw new HttpError(
        400,
        `Could not open the pull request with the workflow: ${error instanceof Error ? error.message : String(error)}. Check that the app is installed on ${config.repository} and that you accepted its permissions, or commit the workflow yourself`,
        { code: "setup_failed" }
      );
    }
  };

  /**
   * The provider token columns of a runner from its `POST` or `PATCH` body:
   * sealed, or empty for one that uses its owner's GitHub connection
   * (`connection: "app"`), checked against the runner's workflow. With
   * `setup`, a missing workflow gets a pull request: `setup_pull_request`.
   */
  const connect = async (who, { id, kind, config, secret, connection, setup = false }) => {
    if (connection !== "app") {
      return { ...(await sealSecret({ id, kind, config, secret })), connection: "token" };
    }
    if (kind !== "github") {
      throw new HttpError(400, "Only a github runner uses the GitHub connection");
    }
    try {
      await github.withToken(who.owner, (token) => verifiers.github?.({ config, secret: token }));
    } catch (error) {
      if (setup && error?.status === 404) {
        return { ...APP_SECRET, setup_pull_request: await openSetup(who, config) };
      }
      throw new HttpError(
        400,
        `The GitHub connection can't start this runner: ${error instanceof Error ? error.message : String(error)}. Check that the app is installed on ${config.repository} and that the workflow is on its default branch`,
        { code: "token_refused" }
      );
    }
    return APP_SECRET;
  };

  /** Store a new runner's API token in its repository: `{ secretStored, error? }`. */
  const storeToken = async (who, config, token) => {
    try {
      await github.withToken(who.owner, (secret) =>
        repositorySetup.storeSecret({ config, secret, name: RUNNER_TOKEN_SECRET, value: token })
      );
      return { secretStored: true };
    } catch (error) {
      onError?.(error);
      return { secretStored: false, error: error instanceof Error ? error.message : String(error) };
    }
  };

  const createRunner = async (who, request) => {
    requireManager(who, "add a runner");
    const body = await readJson(request);
    const kind = text(body?.kind);
    if (!RUNNER_KINDS.includes(kind)) {
      throw new HttpError(400, `kind must be one of ${RUNNER_KINDS.join(", ")}`);
    }
    const label = text(body.label);
    if (label === "") {
      throw new HttpError(400, "Name the runner");
    }
    if (label.length > MAX_LABEL_LENGTH) {
      throw new HttpError(400, `Keep the name under ${MAX_LABEL_LENGTH + 1} characters`);
    }
    const { config, secret } = await validators[kind](body, who);
    const setup = body.setup === true;
    if (setup && (body.connection !== "app" || repositorySetup === undefined)) {
      throw new HttpError(400, "Only a github runner on the GitHub connection can be set up");
    }
    const id = randomToken(9);
    const sealed = await connect(who, {
      id,
      kind,
      config,
      secret,
      connection: body.connection,
      setup,
    });
    const issued =
      TOKEN_KINDS.includes(kind) && issueToken !== undefined
        ? await issueToken({ owner: who.owner, kind: "runner", label: `Runner: ${label}` })
        : undefined;
    const createdAt = now();
    await db
      .prepare(
        "INSERT INTO runners (id, owner, kind, label, config, secret, secret_hint, secret_expires_at, connection, setup_pull_request, created_at, token_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(
        id,
        who.owner,
        kind,
        label,
        JSON.stringify(config),
        sealed.secret,
        sealed.secret_hint,
        sealed.secret_expires_at,
        sealed.connection,
        sealed.setup_pull_request ?? null,
        createdAt,
        issued?.id ?? null
      )
      .run();
    const stored =
      setup && issued !== undefined ? await storeToken(who, config, issued.token) : undefined;
    return json(
      {
        ...runnerSummary({
          id,
          kind,
          label,
          config: JSON.stringify(config),
          ...sealed,
          created_at: createdAt,
          token_id: issued?.id ?? null,
        }),
        ...(stored === undefined ? {} : { setup: stored }),
        // Shown once, unless it is stored: the runner's API token, for the CI secret.
        ...(issued === undefined || stored?.secretStored === true
          ? {}
          : {
              token: issued.token,
              tokenSecret: kind === "cloudflare" ? WORKER_TOKEN_SECRET : RUNNER_TOKEN_SECRET,
            }),
      },
      201
    );
  };

  /**
   * `PATCH /v1/runners/:id` `{ secret }`, or `{ connection: "app" }`: replace
   * its provider token, or use its owner's GitHub connection instead, keeping
   * the runner's own API token.
   */
  const replaceSecret = async (who, id, request) => {
    requireManager(who, "change a runner");
    const body = await readJson(request);
    const runner = await db
      .prepare("SELECT * FROM runners WHERE id = ? AND owner = ?")
      .bind(id, who.owner)
      .first();
    if (runner === null) {
      throw new HttpError(404, "No such runner");
    }
    if (runner.kind === "device") {
      throw new HttpError(400, "A device has no token to replace");
    }
    const sealed = await connect(who, {
      id,
      connection: body?.connection,
      kind: runner.kind,
      config: JSON.parse(runner.config),
      secret: text(body?.secret),
    });
    await db
      .prepare(
        "UPDATE runners SET secret = ?, secret_hint = ?, secret_expires_at = ?, connection = ?, secret_refused_at = NULL, health_checked_at = NULL, health_reason = NULL, setup_pull_request = NULL WHERE id = ? AND owner = ?"
      )
      .bind(
        sealed.secret,
        sealed.secret_hint,
        sealed.secret_expires_at,
        sealed.connection,
        id,
        who.owner
      )
      .run();
    return json(
      runnerSummary(
        {
          ...runner,
          ...sealed,
          secret_refused_at: null,
          health_reason: null,
          setup_pull_request: null,
        },
        await availabilityContext(who.owner)
      )
    );
  };

  const deleteRunner = async (who, id) => {
    requireManager(who, "remove a runner");
    const runner = await db
      .prepare("SELECT token_id FROM runners WHERE id = ? AND owner = ?")
      .bind(id, who.owner)
      .first();
    if (runner === null) {
      throw new HttpError(404, "No such runner");
    }
    await db.batch([
      db.prepare("DELETE FROM runners WHERE id = ? AND owner = ?").bind(id, who.owner),
      // Its API token goes with it.
      db
        .prepare(
          "UPDATE tokens SET revoked_at = ? WHERE id = ? AND owner = ? AND kind = 'runner' AND revoked_at IS NULL"
        )
        .bind(now(), runner.token_id, who.owner),
    ]);
    return json({ id, deleted: true });
  };

  const runnersApi = async (who, request, url) => {
    requirePerson(who);
    const [, , id, ...rest] = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (id === "github" && rest.length === 1) {
      return github.api(who, request, rest[0]);
    }
    if (rest.length > 0) {
      throw new HttpError(404, "Not found");
    }
    if (id === undefined && request.method === "GET") {
      return listRunners(who, url);
    }
    if (id === undefined && request.method === "POST") {
      return createRunner(who, request);
    }
    if (id !== undefined && request.method === "PATCH") {
      return replaceSecret(who, id, request);
    }
    if (id !== undefined && request.method === "DELETE") {
      return deleteRunner(who, id);
    }
    throw new HttpError(405, "method not allowed");
  };

  // Jobs.

  const findJob = async (who, id) => {
    const row = await db
      .prepare("SELECT * FROM jobs WHERE id = ? AND owner = ?")
      .bind(id, who.owner)
      .first();
    if (row === null) {
      throw new HttpError(404, `No job ${id}`);
    }
    return row;
  };

  const leaseOf = (jobId) =>
    db.prepare("SELECT * FROM session_leases WHERE job_id = ?").bind(jobId).first();

  const readJob = (id) => db.prepare("SELECT * FROM jobs WHERE id = ?").bind(id).first();

  /** Move a queued job to `state`; a runner may have claimed it meanwhile. */
  const transitionQueued = (id, state, error = null) =>
    db
      .prepare(
        "UPDATE jobs SET state = ?, error = ?, updated_at = ? WHERE id = ? AND state = 'queued'"
      )
      .bind(state, error, now(), id)
      .run();

  /** Start the job on its runner, when its kind has a dispatcher. */
  const dispatch = async (job, runner) => {
    const dispatcher = dispatchers[runner.kind];
    if (dispatcher === undefined) {
      return job;
    }
    try {
      const start = (secret) =>
        dispatcher({ job: jobSummary(job), runner: runnerSummary(runner), secret });
      if (runner.connection === "app") {
        await github.withToken(runner.owner, start);
      } else {
        await start(
          runner.secret === null
            ? undefined
            : await decryptSecret(await key(), runner.id, runner.secret)
        );
      }
      await transitionQueued(job.id, "dispatched");
      return await readJob(job.id);
    } catch (error) {
      onError?.(error);
      if (error?.refused === true) {
        // Not a token the user replaced while this ran.
        await db
          .prepare("UPDATE runners SET secret_refused_at = ? WHERE id = ? AND secret = ?")
          .bind(now(), runner.id, runner.secret)
          .run();
      }
      const message = `Dispatch failed: ${error instanceof Error ? error.message : String(error)}`;
      await transitionQueued(job.id, "failed", message);
      return await readJob(job.id);
    }
  };

  /** `POST /v1/sessions/:id/continue` `{ runnerId, prompt? }`. */
  const continueSession = async (who, sessionId, request) => {
    requirePerson(who);
    if (!SESSION_ID_PATTERN.test(sessionId)) {
      throw new HttpError(404, `No session ${sessionId}`);
    }
    const body = await readJson(request);
    const session = await findSession(who.owner, sessionId);
    if (session === null) {
      throw new HttpError(404, `No session ${sessionId}`);
    }
    const runner = await db
      .prepare("SELECT * FROM runners WHERE id = ? AND owner = ?")
      .bind(text(body?.runnerId), who.owner)
      .first();
    if (runner === null) {
      throw new HttpError(400, "runnerId must be one of your runners");
    }
    const target = runnerSummary(
      await checkHealth(runner),
      await availabilityContext(who.owner, sessionRepository(session))
    );
    if (!target.available) {
      throw new HttpError(409, `${runner.label} is unavailable: ${target.reason}`, {
        code: "unavailable",
        reason: target.reason,
      });
    }
    const prompt = body.prompt === undefined || body.prompt === null ? "" : body.prompt;
    if (typeof prompt !== "string" || prompt.length > MAX_PROMPT_LENGTH) {
      throw new HttpError(
        400,
        `prompt must be a string of at most ${MAX_PROMPT_LENGTH} characters`
      );
    }
    await sweep();
    const at = now();
    const job = {
      id: randomToken(9),
      owner: who.owner,
      session_id: sessionId,
      runner_id: runner.id,
      prompt: prompt.trim() === "" ? null : prompt,
      state: "queued",
      error: null,
      token_id: null,
      created_at: at,
      updated_at: at,
    };
    // Only insert when no other job of the session is open, atomically.
    const { meta } = await db
      .prepare(
        `INSERT INTO jobs (id, owner, session_id, runner_id, prompt, state, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, 'queued', ?, ?
         WHERE NOT EXISTS (
           SELECT 1 FROM jobs WHERE owner = ? AND session_id = ?
           AND state IN (${OPEN_STATES.map(() => "?").join(", ")})
         )`
      )
      .bind(
        job.id,
        job.owner,
        job.session_id,
        job.runner_id,
        job.prompt,
        at,
        at,
        who.owner,
        sessionId,
        ...OPEN_STATES
      )
      .run();
    if ((meta?.changes ?? 0) === 0) {
      const open = await db
        .prepare(
          `SELECT id, state FROM jobs WHERE owner = ? AND session_id = ?
           AND state IN (${OPEN_STATES.map(() => "?").join(", ")}) LIMIT 1`
        )
        .bind(who.owner, sessionId, ...OPEN_STATES)
        .first();
      throw new HttpError(
        409,
        open === null
          ? `Session ${sessionId} already has an open job`
          : `Session ${sessionId} already has job ${open.id} (${open.state})`,
        { code: "busy", ...(open === null ? {} : { jobId: open.id }) }
      );
    }
    const warning = continueWarning(session, target);
    return json(
      { ...jobSummary(await dispatch(job, runner)), ...(warning === undefined ? {} : { warning }) },
      201
    );
  };

  const listJobs = async (who, url) => {
    const filters = [];
    const values = [];
    for (const [param, column] of [
      ["sessionId", "session_id"],
      ["runnerId", "runner_id"],
      ["state", "state"],
    ]) {
      const value = url.searchParams.get(param);
      if (value !== null) {
        filters.push(` AND ${column} = ?`);
        values.push(value);
      }
    }
    const { results } = await db
      .prepare(
        `SELECT * FROM jobs WHERE owner = ?${filters.join("")} ORDER BY created_at DESC LIMIT 100`
      )
      .bind(who.owner, ...values)
      .all();
    return json(results.map((row) => jobSummary(row)));
  };

  /** The claiming token's job and lease, for heartbeat and finish. */
  const heldJob = async (who, id) => {
    const job = await findJob(who, id);
    if (job.token_id !== who.tokenId) {
      throw new HttpError(403, `Job ${id} was claimed by another runner`);
    }
    const lease = await leaseOf(id);
    if (lease === null || !["claimed", "running"].includes(job.state)) {
      throw new HttpError(409, `Job ${id} is ${job.state}; its lease is gone`, {
        code: "lease_lost",
        state: job.state,
      });
    }
    return { job, lease };
  };

  const claimJob = async (who, id) => {
    if (who.tokenId === undefined) {
      throw new HttpError(403, "Claim a job with an API token");
    }
    await sweep();
    const job = await findJob(who, id);
    if (job.state !== "queued" && job.state !== "dispatched") {
      throw new HttpError(409, `Job ${id} is ${job.state}`, {
        code: "not_claimable",
        state: job.state,
      });
    }
    const expiresAt = now() + LEASE_TTL_MS;
    const { meta } = await db
      .prepare(
        `INSERT INTO session_leases (owner, session_id, job_id, token_id, expires_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT (owner, session_id) DO NOTHING`
      )
      .bind(job.owner, job.session_id, id, who.tokenId, expiresAt)
      .run();
    if ((meta?.changes ?? 0) === 0) {
      throw new HttpError(409, `Session ${job.session_id} is leased to another job`, {
        code: "leased",
      });
    }
    const { meta: updated } = await db
      .prepare(
        "UPDATE jobs SET state = 'claimed', token_id = ?, updated_at = ? WHERE id = ? AND state IN ('queued', 'dispatched')"
      )
      .bind(who.tokenId, now(), id)
      .run();
    if ((updated?.changes ?? 0) === 0) {
      await db.prepare("DELETE FROM session_leases WHERE job_id = ?").bind(id).run();
      throw new HttpError(409, `Job ${id} was claimed meanwhile`, { code: "not_claimable" });
    }
    const claimed = await findJob(who, id);
    return json({
      ...jobSummary(claimed, { expires_at: expiresAt }),
      owner: job.owner,
      heartbeatSeconds: HEARTBEAT_SECONDS,
    });
  };

  const heartbeatJob = async (who, id) => {
    await sweep();
    const { job } = await heldJob(who, id);
    const expiresAt = now() + LEASE_TTL_MS;
    await db.batch([
      db.prepare("UPDATE session_leases SET expires_at = ? WHERE job_id = ?").bind(expiresAt, id),
      db.prepare("UPDATE jobs SET state = 'running', updated_at = ? WHERE id = ?").bind(now(), id),
    ]);
    return json({
      ...jobSummary({ ...job, state: "running", updated_at: now() }, { expires_at: expiresAt }),
      heartbeatSeconds: HEARTBEAT_SECONDS,
    });
  };

  const finishJob = async (who, id, request) => {
    const body = await readJson(request);
    await sweep();
    const { job } = await heldJob(who, id);
    const ok = body?.ok !== false;
    const error = ok ? null : text(body?.error).slice(0, 2000) || "The runner failed";
    await db.batch([
      db
        .prepare("UPDATE jobs SET state = ?, error = ?, updated_at = ? WHERE id = ?")
        .bind(ok ? "done" : "failed", error, now(), id),
      db.prepare("DELETE FROM session_leases WHERE job_id = ?").bind(id),
    ]);
    return json(jobSummary({ ...job, state: ok ? "done" : "failed", error, updated_at: now() }));
  };

  /** A CI runner's token only runs the jobs of its own runner. */
  const requireRunnerJob = async (who, id, route) => {
    if (!["GET :id", "POST :id claim", "POST :id heartbeat", "POST :id finish"].includes(route)) {
      throw new HttpError(403, "A runner token only runs its runner's jobs");
    }
    const row = await db
      .prepare(
        "SELECT jobs.id FROM jobs JOIN runners ON runners.id = jobs.runner_id WHERE jobs.id = ? AND jobs.owner = ? AND runners.token_id = ?"
      )
      .bind(id, who.owner, who.tokenId)
      .first();
    if (row === null) {
      throw new HttpError(404, `No job ${id}`);
    }
  };

  const jobsApi = async (who, request, url) => {
    const [, , id, action, ...rest] = url.pathname
      .split("/")
      .filter(Boolean)
      .map(decodeURIComponent);
    if (rest.length > 0) {
      throw new HttpError(404, "Not found");
    }
    const route = `${request.method} ${id === undefined ? "" : ":id"}${action === undefined ? "" : ` ${action}`}`;
    if (who.kind === "runner") {
      await requireRunnerJob(who, id, route);
    } else {
      requirePerson(who);
    }
    if (route === "GET ") {
      await sweep();
      return listJobs(who, url);
    }
    if (route === "GET :id") {
      await sweep();
      const job = await findJob(who, id);
      return json(jobSummary(job, await leaseOf(id)));
    }
    if (route === "POST :id claim") {
      return claimJob(who, id);
    }
    if (route === "POST :id heartbeat") {
      return heartbeatJob(who, id);
    }
    if (route === "POST :id finish") {
      return finishJob(who, id, request);
    }
    throw new HttpError(id === undefined || action === undefined ? 405 : 404, "Not found");
  };

  // Device presence.

  const parseRepositories = (value) => {
    if (!Array.isArray(value) || value.length > MAX_REPOSITORIES) {
      throw new HttpError(
        400,
        `repositories must be a list of at most ${MAX_REPOSITORIES} { path, remote? }`
      );
    }
    return value.map((item) => {
      const path = text(item?.path);
      if (path === "" || path.length > MAX_PATH_LENGTH) {
        throw new HttpError(400, "every repository needs a path");
      }
      const remote = normalizeRemote(item?.remote);
      return remote === undefined ? { path } : { path, remote };
    });
  };

  /**
   * The queued jobs of the runners on device token `tokenId`, each with
   * `cwd`: the device's directory of the session's repository.
   */
  const deviceJobs = async (owner, tokenId, repositories) => {
    const { results } = await db
      .prepare(
        `SELECT jobs.*, sessions.cwd AS session_cwd, sessions.metadata AS session_metadata
         FROM jobs
         JOIN runners ON runners.id = jobs.runner_id AND runners.owner = jobs.owner
         LEFT JOIN sessions ON sessions.owner = jobs.owner AND sessions.id = jobs.session_id
         WHERE jobs.owner = ? AND jobs.state = 'queued' AND runners.kind = 'device'
           AND json_extract(runners.config, '$.tokenId') = ?
         ORDER BY jobs.created_at`
      )
      .bind(owner, tokenId)
      .all();
    return results.map((row) => {
      const repository = matchRepository(
        repositories,
        sessionRepository({ cwd: row.session_cwd, metadata: row.session_metadata })
      );
      return {
        ...jobSummary(row),
        ...(repository === undefined ? {} : { cwd: repository.path }),
      };
    });
  };

  /** Make the device of token `tokenId` a runner, unless it is one already. */
  const registerDevice = async (who, host) => {
    const token = await db
      .prepare("SELECT label FROM tokens WHERE id = ?")
      .bind(who.tokenId)
      .first();
    const label = text(token?.label).slice(0, MAX_LABEL_LENGTH) || host || "Device";
    await db
      .prepare(
        `INSERT INTO runners (id, owner, kind, label, config, created_at)
         SELECT ?, ?, 'device', ?, ?, ?
         WHERE NOT EXISTS (
           SELECT 1 FROM runners WHERE owner = ? AND kind = 'device'
           AND json_extract(config, '$.tokenId') = ?
         )`
      )
      .bind(
        randomToken(9),
        who.owner,
        label,
        JSON.stringify({ tokenId: who.tokenId }),
        now(),
        who.owner,
        who.tokenId
      )
      .run();
  };

  /**
   * `POST /v1/presence` `{ state?: "online" | "stopped", host?,
   * repositories: [{ path, remote? }], register? }`, from a device's daemon
   * every `PRESENCE_HEARTBEAT_SECONDS`. `register: true`, which the daemon
   * sends when it starts, adds the device to the runners. Answers the queued
   * jobs for it to run.
   */
  const presenceApi = async (who, request) => {
    if (request.method !== "POST") {
      throw new HttpError(405, "method not allowed");
    }
    if (who.kind !== "device" || who.tokenId === undefined) {
      throw new HttpError(403, "Only signed-in devices report presence");
    }
    const body = await readJson(request);
    const state = body?.state ?? "online";
    if (state !== "online" && state !== "stopped") {
      throw new HttpError(400, "state must be online or stopped");
    }
    const repositories = parseRepositories(body?.repositories ?? []);
    const host = text(body?.host).slice(0, MAX_LABEL_LENGTH) || null;
    const at = now();
    await db
      .prepare(
        `INSERT INTO device_presence (token_id, owner, host, repositories, seen_at, stopped_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (token_id) DO UPDATE SET owner = excluded.owner, host = excluded.host,
           repositories = excluded.repositories, seen_at = excluded.seen_at,
           stopped_at = excluded.stopped_at`
      )
      .bind(
        who.tokenId,
        who.owner,
        host,
        JSON.stringify(repositories),
        at,
        state === "stopped" ? at : null
      )
      .run();
    if (body?.register === true && state === "online") {
      await registerDevice(who, host);
    }
    return json({
      state,
      heartbeatSeconds: PRESENCE_HEARTBEAT_SECONDS,
      ttlSeconds: PRESENCE_TTL_MS / 1000,
      jobs: state === "stopped" ? [] : await deviceJobs(who.owner, who.tokenId, repositories),
    });
  };

  return { assertWriter, continueSession, jobsApi, presenceApi, runnersApi };
};

export {
  TOKEN_KINDS,
  HEARTBEAT_SECONDS,
  JOB_STATES,
  LEASE_TTL_MS,
  PRESENCE_HEARTBEAT_SECONDS,
  PRESENCE_TTL_MS,
  RUNNER_KINDS,
  RUNNER_TOKEN_SECRET,
  WORKER_TOKEN_SECRET,
  createRunners,
  decryptSecret,
  encryptSecret,
  normalizeRemote,
  secretKey,
};
