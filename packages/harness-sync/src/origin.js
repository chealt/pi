/**
 * The origin tag of sessions synced from here, from an environment object
 * (`process.env` on Bun and Node, the Worker's `env` on Cloudflare), so this
 * module stays runtime-agnostic.
 *
 * @returns {{ runtime: "local" | "github-actions" | "cloudflare", host?: string, repo?: string, runId?: string }}
 */
const detectOrigin = (env = {}, { host, runtime } = {}) => {
  if (runtime === "cloudflare") {
    return { runtime, host };
  }
  if (env.GITHUB_ACTIONS === "true") {
    return {
      runtime: "github-actions",
      host: host ?? env.RUNNER_NAME,
      repo: env.GITHUB_REPOSITORY,
      runId: env.GITHUB_RUN_ID,
    };
  }
  return { runtime: runtime ?? "local", host };
};

/**
 * A token provider for GitHub Actions: requests the workflow's OIDC token
 * (the job needs `id-token: write`) and exchanges it with the sync server
 * for a short-lived sync token, cached until shortly before it expires.
 * The server decides which repositories may sync.
 */
const githubActionsToken = ({
  url,
  env,
  audience = "chealt-harness-sync",
  fetch: fetchImpl = globalThis.fetch,
}) => {
  let cached;
  return async () => {
    if (cached !== undefined && cached.expiresAt - 60_000 > Date.now()) {
      return cached.token;
    }
    const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
    const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    if (!requestUrl || !requestToken) {
      throw new Error("No GitHub Actions OIDC token: the job needs `permissions: id-token: write`");
    }
    const separator = requestUrl.includes("?") ? "&" : "?";
    const oidc = await fetchImpl(
      `${requestUrl}${separator}audience=${encodeURIComponent(audience)}`,
      { headers: { authorization: `Bearer ${requestToken}` } }
    );
    if (!oidc.ok) {
      throw new Error(`GitHub refused the OIDC token request (${oidc.status})`);
    }
    const { value } = await oidc.json();
    const exchange = await fetchImpl(`${String(url).replace(/\/+$/, "")}/v1/auth/github-actions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: value }),
    });
    if (!exchange.ok) {
      throw new Error(`The sync server refused the OIDC token (${exchange.status})`);
    }
    const { token, expiresAt } = await exchange.json();
    cached = {
      token,
      expiresAt: expiresAt === undefined ? Date.now() + 300_000 : Date.parse(expiresAt),
    };
    return token;
  };
};

export { detectOrigin, githubActionsToken };
