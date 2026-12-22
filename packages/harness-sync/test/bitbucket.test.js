import { describe, expect, test } from "bun:test";
import {
  bitbucketPipelinesToken,
  createSyncClient,
  detectOrigin,
  resolveSyncConfig,
} from "../index.js";

const BASE = "https://sync.test";

describe("Bitbucket Pipelines origin", () => {
  test("detects the Pipelines step and its repository and build", () => {
    const env = {
      BITBUCKET_BUILD_NUMBER: "42",
      BITBUCKET_REPO_FULL_NAME: "chealt/pi",
      BITBUCKET_STEP_UUID: "{step}",
    };
    expect(detectOrigin(env)).toEqual({
      runtime: "bitbucket-pipelines",
      host: "{step}",
      repo: "chealt/pi",
      runId: "42",
    });
  });
});

describe("Bitbucket Pipelines OIDC auth", () => {
  test("reads BITBUCKET_STEP_OIDC_TOKEN, exchanges it and caches the sync token", async () => {
    const calls = [];
    const fetch = async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return Response.json({
        token: "sync",
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      });
    };
    const token = bitbucketPipelinesToken({
      url: `${BASE}/`,
      env: { BITBUCKET_STEP_OIDC_TOKEN: "oidc" },
      fetch,
    });
    expect(await token()).toBe("sync");
    expect(await token()).toBe("sync");
    expect(calls).toEqual([
      { url: `${BASE}/v1/auth/bitbucket-pipelines`, body: { token: "oidc" } },
    ]);
  });

  test("requests a token from a configured endpoint with the audience", async () => {
    const calls = [];
    const fetch = async (url, init) => {
      calls.push({ url: String(url), authorization: init.headers?.authorization });
      if (String(url).startsWith("https://oidc.test")) {
        return Response.json({ value: "from-endpoint" });
      }
      return Response.json({
        token: "sync",
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      });
    };
    const token = bitbucketPipelinesToken({
      url: BASE,
      env: {
        BITBUCKET_OIDC_TOKEN_URL: "https://oidc.test/token?x=1",
        BITBUCKET_OIDC_TOKEN_REQUEST_TOKEN: "request",
      },
      fetch,
    });
    expect(await token()).toBe("sync");
    expect(calls).toEqual([
      {
        url: "https://oidc.test/token?x=1&audience=chealt-harness-sync",
        authorization: "Bearer request",
      },
      { url: `${BASE}/v1/auth/bitbucket-pipelines`, authorization: undefined },
    ]);
  });

  test("fails clearly without a token or endpoint and on refusal", async () => {
    await expect(bitbucketPipelinesToken({ url: BASE, env: {} })()).rejects.toThrow(
      "BITBUCKET_STEP_OIDC_TOKEN"
    );
    const refusal = async () => new Response("no", { status: 403 });
    await expect(
      bitbucketPipelinesToken({
        url: BASE,
        env: { BITBUCKET_STEP_OIDC_TOKEN: "oidc" },
        fetch: refusal,
      })()
    ).rejects.toThrow("403");
  });

  test("resolveSyncConfig selects it in Pipelines when a URL is configured", async () => {
    const config = resolveSyncConfig({
      agentDir: "/nonexistent",
      env: {
        BITBUCKET_REPO_FULL_NAME: "chealt/pi",
        BITBUCKET_STEP_OIDC_TOKEN: "oidc",
        CHEALT_SYNC_URL: BASE,
      },
    });
    expect(config.url).toBe(BASE);
    expect(typeof config.token).toBe("function");

    const seen = [];
    const fetch = async (url, init) => {
      if (String(url).endsWith("/v1/auth/bitbucket-pipelines")) {
        return Response.json({
          token: "sync",
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        });
      }
      seen.push(init.headers.authorization);
      return Response.json({}, { status: 404 });
    };
    const client = createSyncClient({
      url: BASE,
      token: bitbucketPipelinesToken({
        url: BASE,
        env: { BITBUCKET_STEP_OIDC_TOKEN: "oidc" },
        fetch,
      }),
      fetch,
    });
    expect(await client.status("s1")).toBeUndefined();
    expect(seen).toEqual(["Bearer sync"]);
  });
});
