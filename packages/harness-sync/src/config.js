import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { createSyncClient } from "./client.js";
import { loadOrCreateDeviceKeys } from "./device-keys.js";
import { detectOrigin, githubActionsToken, githubOidcToken, usesGithubOidc } from "./origin.js";
import { createSignalDevice } from "./signal-session.js";
import { createEncryptedSyncClient } from "./snapshot-encryption.js";

/** Where `login` stores `{ url, token, userId, deviceId }`, under the agent dir. */
const SYNC_CREDENTIALS_PATH = "harness/sync.json";

/** Signal session state and session keys for end-to-end encryption, under the agent dir. */
const SIGNAL_STATE_PATH = "harness/signal-state.json";
const SESSION_KEYS_PATH = "harness/session-keys.json";

/** Whether end-to-end encryption is on: `encrypt`, or `$CHEALT_HARNESS_SYNC_E2E`. */
const syncEncrypted = ({ encrypt, env = process.env } = {}) =>
  encrypt ?? ["1", "true", "on"].includes(env.CHEALT_HARNESS_SYNC_E2E ?? "");

/** The sync server when none is configured: the deployed harness-cloud. */
const DEFAULT_SYNC_URL = "https://chealt-harness-cloud.chealt.workers.dev";

/** The web UI in front of `DEFAULT_SYNC_URL`. */
const DEFAULT_UI_URL = "https://chealt-harness-ui.chealt.workers.dev";

/**
 * The web UI for `serverUrl`: `$CHEALT_UI_URL`, or `DEFAULT_UI_URL` for the
 * default server. `undefined` when there is none to link to.
 */
const syncUiUrl = (serverUrl, env = process.env) =>
  (env.CHEALT_UI_URL || undefined) ?? (serverUrl === DEFAULT_SYNC_URL ? DEFAULT_UI_URL : undefined);

const readSyncCredentials = (agentDir) => {
  try {
    return JSON.parse(readFileSync(join(agentDir, SYNC_CREDENTIALS_PATH), "utf8"));
  } catch {
    return {};
  }
};

/**
 * The sync server and token configured on this machine, or `undefined` when
 * there is none. The URL is `url`, `$CHEALT_SYNC_URL` or the one `login`
 * stored; the token is `$CHEALT_SYNC_TOKEN`, the stored one (for the same
 * URL), or on GitHub Actions the workflow's OIDC token exchanged with the
 * server. With `$CHEALT_SYNC_AUTH=github-oidc` the workflow's OIDC ID token
 * (audience `$CHEALT_SYNC_OIDC_AUDIENCE`, default `harness-cloud`) is sent
 * as the Bearer token directly, refreshed near expiry; no stored secret.
 * `$CHEALT_SYNC=off` disables sync. With the stored token, the result also
 * has the stored `userId` and `deviceId` (this machine's Signal address).
 */
/** Whether `$CHEALT_SYNC` turns sync off. */
const syncDisabled = (env = process.env) =>
  env.CHEALT_SYNC === "off" || env.CHEALT_SYNC === "0" || env.CHEALT_SYNC === "false";

/**
 * The sync server: `url`, `$CHEALT_SYNC_URL`, the one `login` stored, or
 * `DEFAULT_SYNC_URL`.
 */
const syncServerUrl = ({ agentDir, env = process.env, url } = {}) =>
  url ??
  (env.CHEALT_SYNC_URL || undefined) ??
  readSyncCredentials(agentDir).url ??
  DEFAULT_SYNC_URL;

const resolveSyncConfig = ({ agentDir, env = process.env, url } = {}) => {
  if (syncDisabled(env)) {
    return undefined;
  }
  const saved = readSyncCredentials(agentDir);
  const explicitUrl = url ?? (env.CHEALT_SYNC_URL || undefined) ?? saved.url;
  const serverUrl = explicitUrl ?? DEFAULT_SYNC_URL;
  // CI authenticates only against a server it was pointed at: the default
  // server is for people who signed in with `login`.
  if (explicitUrl !== undefined && usesGithubOidc(env)) {
    return {
      url: serverUrl,
      token: githubOidcToken({ env, audience: env.CHEALT_SYNC_OIDC_AUDIENCE || undefined }),
    };
  }
  const token =
    env.CHEALT_SYNC_TOKEN ||
    (saved.url === serverUrl ? saved.token : undefined) ||
    (env.GITHUB_ACTIONS === "true" && explicitUrl !== undefined
      ? githubActionsToken({ url: serverUrl, env })
      : undefined);
  if (token === undefined) {
    return undefined;
  }
  const device =
    token === saved.token && saved.url === serverUrl
      ? {
          ...(typeof saved.userId === "string" ? { userId: saved.userId } : {}),
          ...(Number.isInteger(saved.deviceId) ? { deviceId: saved.deviceId } : {}),
        }
      : {};
  return { url: serverUrl, token, ...device };
};

/**
 * A sync client for `resolveSyncConfig`'s server, or `undefined`. With
 * `encrypt: true` or `$CHEALT_HARNESS_SYNC_E2E=1` (off by default until the
 * web UI can decrypt) it encrypts end to end (`createEncryptedSyncClient`),
 * with this device's keys under `<agentDir>/harness/` and the `userId` and
 * `deviceId` `login` stored; it throws when they are missing.
 */
const resolveSyncClient = ({ host = hostname(), fetch, encrypt, ...options } = {}) => {
  const config = resolveSyncConfig(options);
  if (config === undefined) {
    return undefined;
  }
  const { deviceId, ...clientConfig } = config;
  const client = createSyncClient({
    ...clientConfig,
    fetch,
    origin: detectOrigin(options.env ?? process.env, { host }),
  });
  if (!syncEncrypted({ encrypt, env: options.env })) {
    return client;
  }
  const { agentDir } = options;
  if (agentDir === undefined || config.userId === undefined || deviceId === undefined) {
    throw new Error(
      "End-to-end encrypted sync needs the userId and deviceId stored by login: run login again"
    );
  }
  const device = createSignalDevice({
    keys: loadOrCreateDeviceKeys(agentDir),
    userId: config.userId,
    deviceId,
    statePath: join(agentDir, SIGNAL_STATE_PATH),
  });
  return createEncryptedSyncClient({
    client,
    device,
    userId: config.userId,
    keysPath: join(agentDir, SESSION_KEYS_PATH),
  });
};

/**
 * Store `{ url, token }`, and the account `userId` and Signal `deviceId` when
 * given, for later runs, readable only by this user.
 */
const saveSyncCredentials = (agentDir, { url, token, userId, deviceId }) => {
  const path = join(agentDir, SYNC_CREDENTIALS_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ url, token, userId, deviceId }, null, 2)}\n`, {
    mode: 0o600,
  });
  chmodSync(path, 0o600);
  return path;
};

/** Forget the stored token. Revoke it on the server to end it there too. */
const forgetSyncCredentials = (agentDir) => {
  const path = join(agentDir, SYNC_CREDENTIALS_PATH);
  rmSync(path, { force: true });
  return path;
};

export {
  DEFAULT_SYNC_URL,
  DEFAULT_UI_URL,
  SYNC_CREDENTIALS_PATH,
  forgetSyncCredentials,
  readSyncCredentials,
  resolveSyncClient,
  resolveSyncConfig,
  saveSyncCredentials,
  syncDisabled,
  syncEncrypted,
  syncServerUrl,
  syncUiUrl,
};
