import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { createSyncClient } from "./client.js";
import { loadOrCreateDeviceKeys } from "./device-keys.js";
import { deviceLogin } from "./login.js";
import { detectOrigin, githubActionsToken, githubOidcToken, usesGithubOidc } from "./origin.js";

/** Where `login` stores `{ url, token }`, under the agent dir. */
const SYNC_CREDENTIALS_PATH = "harness/sync.json";

/** The sync server when none is configured: the deployed harness-cloud. */
const DEFAULT_SYNC_URL = "https://chealt-harness-cloud.chealt.workers.dev";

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
 * `$CHEALT_SYNC=off` disables sync.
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
  return { url: serverUrl, token };
};

/** A sync client for `resolveSyncConfig`'s server, or `undefined`. */
const resolveSyncClient = ({ host = hostname(), fetch, ...options } = {}) => {
  const config = resolveSyncConfig(options);
  if (config === undefined) {
    return undefined;
  }
  return createSyncClient({
    ...config,
    fetch,
    origin: detectOrigin(options.env ?? process.env, { host }),
  });
};

/** Store `{ url, token }` for later runs, readable only by this user. */
const saveSyncCredentials = (agentDir, { url, token }) => {
  const path = join(agentDir, SYNC_CREDENTIALS_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ url, token }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
};

/** Forget the stored token. Revoke it on the server to end it there too. */
const forgetSyncCredentials = (agentDir) => {
  const path = join(agentDir, SYNC_CREDENTIALS_PATH);
  rmSync(path, { force: true });
  return path;
};

/**
 * Sign this machine in to the sync server (`syncServerUrl`) with the
 * device-code flow: `onCode` shows the URL and code to approve in a
 * browser, signed in with a passkey. Stores the token and this device's
 * keys, and resolves to `{ url, path }`.
 */
const loginToSync = async ({
  agentDir,
  url,
  env,
  label = `chealt-harness on ${hostname()}`,
  onCode,
  fetch,
}) => {
  const serverUrl = syncServerUrl({ agentDir, env, url });
  const { token } = await deviceLogin({ url: serverUrl, label, onCode, fetch });
  const path = saveSyncCredentials(agentDir, { url: serverUrl, token });
  loadOrCreateDeviceKeys(agentDir);
  return { url: serverUrl, path };
};

export {
  DEFAULT_SYNC_URL,
  SYNC_CREDENTIALS_PATH,
  forgetSyncCredentials,
  loginToSync,
  readSyncCredentials,
  resolveSyncClient,
  resolveSyncConfig,
  saveSyncCredentials,
  syncDisabled,
  syncServerUrl,
};
