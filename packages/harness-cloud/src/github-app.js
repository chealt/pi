const GITHUB_URL = "https://github.com";
const GITHUB_API_URL = "https://api.github.com";
/** The UI route GitHub sends people back to. */
const CALLBACK_PATH = "/auth/github/callback";

/** OAuth errors that mean the grant itself is gone, not that a request failed. */
const REFUSED = new Set(["bad_refresh_token", "bad_verification_code", "unauthorized_client"]);

/**
 * The GitHub App people connect their repositories with (README: Connecting
 * GitHub), from `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_SLUG`,
 * `GITHUB_APP_CLIENT_SECRET` and `UI_ORIGIN`; undefined unless all are set.
 * Its tokens act as the user, on the repositories the app is installed on.
 */
const createGithubApp = ({ env, now, fetch: fetchImpl = fetch, githubUrl = GITHUB_URL }) => {
  const {
    GITHUB_APP_CLIENT_ID: clientId,
    GITHUB_APP_SLUG: slug,
    GITHUB_APP_CLIENT_SECRET: clientSecret,
    UI_ORIGIN: uiOrigin,
  } = env;
  if (!clientId || !slug || !clientSecret || !uiOrigin) {
    return undefined;
  }
  const redirectUri = new URL(CALLBACK_PATH, uiOrigin).href;
  const headers = { accept: "application/vnd.github+json", "user-agent": "chealt-harness-cloud" };

  /**
   * `{ accessToken, refreshToken?, expiresAt }` for an OAuth grant;
   * `expiresAt` is null when the app's tokens don't expire. Rejects with
   * `refused` when GitHub no longer accepts the grant.
   */
  const requestToken = async (grant) => {
    const response = await fetchImpl(`${githubUrl}/login/oauth/access_token`, {
      method: "POST",
      headers: { ...headers, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, ...grant }),
    });
    const data = await response.json().catch(() => ({}));
    // GitHub answers a refused grant with 200 and an `error`.
    if (!response.ok || typeof data.access_token !== "string") {
      throw Object.assign(
        new Error(data.error_description ?? `GitHub answered ${response.status}`),
        { refused: REFUSED.has(data.error) }
      );
    }
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: typeof data.expires_in === "number" ? now() + data.expires_in * 1000 : null,
    };
  };

  return {
    /** Where people install the app, or change which repositories it reads. */
    installUrl: `${githubUrl}/apps/${encodeURIComponent(slug)}/installations/new`,

    authorizeUrl: (state) => {
      const url = new URL(`${githubUrl}/login/oauth/authorize`);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        state,
      }).toString();
      return url.href;
    },

    exchange: (code) => requestToken({ code, redirect_uri: redirectUri }),

    refresh: (refreshToken) =>
      requestToken({ grant_type: "refresh_token", refresh_token: refreshToken }),

    /** Whether the user can reach any installation of the app. */
    isInstalled: async (accessToken) => {
      const response = await fetchImpl(`${GITHUB_API_URL}/user/installations?per_page=1`, {
        headers: { ...headers, authorization: `Bearer ${accessToken}` },
      });
      if (!response.ok) {
        throw new Error(`GitHub answered ${response.status} for the app's installations`);
      }
      return (await response.json()).total_count > 0;
    },

    revoke: async (accessToken) => {
      const response = await fetchImpl(
        `${GITHUB_API_URL}/applications/${encodeURIComponent(clientId)}/token`,
        {
          method: "DELETE",
          headers: {
            ...headers,
            authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ access_token: accessToken }),
        }
      );
      // 404 and 422: it had expired or was revoked already.
      if (!response.ok && response.status !== 404 && response.status !== 422) {
        throw new Error(`GitHub answered ${response.status} revoking a token`);
      }
    },
  };
};

export { createGithubApp };
