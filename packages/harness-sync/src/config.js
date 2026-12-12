import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { createSyncClient } from "./client.js";
import { detectOrigin, githubActionsToken, githubOidcToken, usesGithubOidc } from "./origin.js";

/** Where `chealt-harness-sync login` stores `{ url, token }`, under the agent dir. */
const SYNC_CREDENTIALS_PATH = "harness/sync.json";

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
const resolveSyncConfig = ({ agentDir, env = process.env, url } = {}) => {
  if (env.CHEALT_SYNC === "off" || env.CHEALT_SYNC === "0" || env.CHEALT_SYNC === "false") {
    return undefined;
  }
  const saved = readSyncCredentials(agentDir);
  const serverUrl = url ?? (env.CHEALT_SYNC_URL || undefined) ?? saved.url;
  if (!serverUrl) {
    return undefined;
  }
  if (usesGithubOidc(env)) {
    return {
      url: serverUrl,
      token: githubOidcToken({ env, audience: env.CHEALT_SYNC_OIDC_AUDIENCE || undefined }),
    };
  }
  const token =
    env.CHEALT_SYNC_TOKEN ||
    (saved.url === serverUrl ? saved.token : undefined) ||
    (env.GITHUB_ACTIONS === "true" ? githubActionsToken({ url: serverUrl, env }) : undefined);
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

export { SYNC_CREDENTIALS_PATH, readSyncCredentials, resolveSyncClient, resolveSyncConfig };
