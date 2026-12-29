const GITHUB_URL = "https://github.com";
const GITHUB_API_URL = "https://api.github.com";
/** GitHub's largest page. */
const PER_PAGE = 100;

/** OAuth errors that mean the grant itself is gone, not that a request failed. */
const REFUSED = new Set(["bad_refresh_token", "bad_verification_code", "unauthorized_client"]);

/**
 * A GitHub App people connect their repositories with (README: Connecting
 * GitHub, and Connecting GitHub for runners), from its client id, slug and
 * client secret; undefined unless all, and `uiOrigin`, are set.
 * `callbackPath` is the UI route GitHub sends people back to. Its tokens act
 * as the user, on the repositories the app is installed on.
 */
const createGithubApp = ({
  clientId,
  slug,
  clientSecret,
  uiOrigin,
  callbackPath,
  now,
  fetch: fetchImpl = fetch,
  githubUrl = GITHUB_URL,
}) => {
  if (!clientId || !slug || !clientSecret || !uiOrigin) {
    return undefined;
  }
  const redirectUri = new URL(callbackPath, uiOrigin).href;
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

  /** All of a paged list the token's user reaches: `field` of each page. */
  const list = async (accessToken, path, field) => {
    const found = [];
    for (let page = 1; ; page += 1) {
      const response = await fetchImpl(
        `${GITHUB_API_URL}${path}?per_page=${PER_PAGE}&page=${page}`,
        { headers: { ...headers, authorization: `Bearer ${accessToken}` } }
      );
      if (!response.ok) {
        throw Object.assign(new Error(`GitHub answered ${response.status} for the ${field}`), {
          refused: response.status === 401,
        });
      }
      const items = (await response.json())[field] ?? [];
      found.push(...items);
      if (items.length < PER_PAGE) {
        return found;
      }
    }
  };

  return {
    /** Where people install the app, or change which repositories it reaches. */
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

    /**
     * The repositories the app is installed on that the user can write to,
     * as `owner/name`: archived ones left out, the last pushed first.
     */
    repositories: async (accessToken) => {
      const installations = await list(accessToken, "/user/installations", "installations");
      const repositories = await Promise.all(
        installations
          .filter((installation) => !installation.suspended_at)
          .map(({ id }) =>
            list(accessToken, `/user/installations/${id}/repositories`, "repositories")
          )
      );
      return repositories
        .flat()
        .filter(({ archived, permissions }) => !archived && permissions?.push !== false)
        .toSorted((a, b) => String(b.pushed_at ?? "").localeCompare(String(a.pushed_at ?? "")))
        .map((repository) => repository.full_name);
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
