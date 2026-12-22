/**
 * The origin tag of sessions synced from here, from an environment object
 * (`process.env` on Bun and Node, the Worker's `env` on Cloudflare), so this
 * module stays runtime-agnostic.
 *
 * @returns {{ runtime: "local" | "github-actions" | "bitbucket-pipelines" | "cloudflare", host?: string, repo?: string, runId?: string }}
 */
const detectOrigin = (env = {}, { host, runtime } = {}) => {
  if (runtime === "cloudflare") {
    return { runtime, host };
  }
  if (inBitbucketPipelines(env)) {
    return {
      runtime: "bitbucket-pipelines",
      host: host ?? env.BITBUCKET_STEP_UUID,
      repo: env.BITBUCKET_REPO_FULL_NAME,
      runId: env.BITBUCKET_BUILD_NUMBER,
    };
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

/** The `exp` claim of a JWT in milliseconds, or `undefined`. */
const jwtExpiry = (jwt) => {
  try {
    const payload = String(jwt).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { exp } = JSON.parse(atob(payload));
    return typeof exp === "number" ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
};

/**
 * A token provider that sends the workflow's GitHub OIDC ID token itself as
 * the Bearer token (no exchange, no stored secret). The server verifies it
 * against GitHub's JWKS for `audience`. Cached until a minute before its
 * `exp`, then requested again.
 */
const githubOidcToken = ({
  env,
  audience = "harness-cloud",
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
    const response = await fetchImpl(
      `${requestUrl}${separator}audience=${encodeURIComponent(audience)}`,
      { headers: { authorization: `bearer ${requestToken}` } }
    );
    if (!response.ok) {
      throw new Error(`GitHub refused the OIDC token request (${response.status})`);
    }
    const { value } = await response.json();
    cached = { token: value, expiresAt: jwtExpiry(value) ?? Date.now() + 300_000 };
    return value;
  };
};

/** Whether the environment is a Bitbucket Pipelines step. */
const inBitbucketPipelines = (env = {}) =>
  env.BITBUCKET_PIPELINES === "true" ||
  env.BITBUCKET_BUILD_NUMBER !== undefined ||
  env.BITBUCKET_REPO_FULL_NAME !== undefined ||
  env.BITBUCKET_STEP_OIDC_TOKEN !== undefined;

/**
 * A token provider for Bitbucket Pipelines: reads the step's OIDC token from
 * `BITBUCKET_STEP_OIDC_TOKEN` (or requests one from `BITBUCKET_OIDC_TOKEN_URL`,
 * optionally with `BITBUCKET_OIDC_TOKEN_REQUEST_TOKEN` as a Bearer token) and
 * exchanges it with the sync server for a short-lived sync token, cached until
 * shortly before it expires. The server decides which repositories may sync.
 */
const bitbucketPipelinesToken = ({
  url,
  env,
  audience = "chealt-harness-sync",
  fetch: fetchImpl = globalThis.fetch,
}) => {
  let cached;
  const oidcToken = async () => {
    if (env.BITBUCKET_STEP_OIDC_TOKEN) {
      return env.BITBUCKET_STEP_OIDC_TOKEN;
    }
    const endpoint = env.BITBUCKET_OIDC_TOKEN_URL;
    if (!endpoint) {
      throw new Error(
        "No Bitbucket Pipelines OIDC token: enable OIDC for the repository or set BITBUCKET_STEP_OIDC_TOKEN"
      );
    }
    const requestUrl = new URL(endpoint);
    if (audience && !requestUrl.searchParams.has("audience")) {
      requestUrl.searchParams.set("audience", audience);
    }
    const headers = {};
    if (env.BITBUCKET_OIDC_TOKEN_REQUEST_TOKEN) {
      headers.authorization = `Bearer ${env.BITBUCKET_OIDC_TOKEN_REQUEST_TOKEN}`;
    }
    const response = await fetchImpl(requestUrl, { headers });
    if (!response.ok) {
      throw new Error(`Bitbucket refused the OIDC token request (${response.status})`);
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("json")) {
      const body = await response.json();
      const value = body.value ?? body.token;
      if (typeof value !== "string" || value === "") {
        throw new Error("Bitbucket returned no OIDC token");
      }
      return value;
    }
    const value = (await response.text()).trim();
    if (value === "") {
      throw new Error("Bitbucket returned no OIDC token");
    }
    return value;
  };
  return async () => {
    if (cached !== undefined && cached.expiresAt - 60_000 > Date.now()) {
      return cached.token;
    }
    const value = await oidcToken();
    const exchange = await fetchImpl(
      `${String(url).replace(/\/+$/, "")}/v1/auth/bitbucket-pipelines`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: value }),
      }
    );
    if (!exchange.ok) {
      let detail = "";
      try {
        const body = await exchange.json();
        if (typeof body?.error === "string") {
          detail = `: ${body.error}`;
        }
      } catch {
        // Not a JSON error body.
      }
      throw new Error(
        `The sync server refused the Bitbucket OIDC token (${exchange.status}${detail})`
      );
    }
    const { token, expiresAt } = await exchange.json();
    cached = {
      token,
      expiresAt: expiresAt === undefined ? Date.now() + 300_000 : Date.parse(expiresAt),
    };
    return token;
  };
};

/** Whether `env` selects direct GitHub OIDC auth (`$CHEALT_SYNC_AUTH=github-oidc`). */
const usesGithubOidc = (env = {}) =>
  env.CHEALT_SYNC_AUTH === "github-oidc" || env.CHEALT_SYNC_AUTH === "oidc";

export {
  bitbucketPipelinesToken,
  detectOrigin,
  githubActionsToken,
  githubOidcToken,
  inBitbucketPipelines,
  usesGithubOidc,
};
