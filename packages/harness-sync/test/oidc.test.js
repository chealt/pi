import { describe, expect, test } from "bun:test";
import { createSyncClient, githubOidcToken, resolveSyncConfig } from "../index.js";

const jwt = (exp) =>
  `h.${btoa(JSON.stringify({ exp })).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")}.s`;

const ENV = {
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.test/token?api-version=2.0",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
};

const mockEndpoint = (tokens) => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), authorization: init.headers.authorization });
    return Response.json({ value: tokens[calls.length - 1] });
  };
  return { calls, fetch };
};

describe("GitHub OIDC auth", () => {
  test("requests an ID token with the harness-cloud audience and caches it", async () => {
    const value = jwt(Math.floor(Date.now() / 1000) + 600);
    const { calls, fetch } = mockEndpoint([value]);
    const token = githubOidcToken({ env: ENV, fetch });
    expect(await token()).toBe(value);
    expect(await token()).toBe(value);
    expect(calls).toEqual([
      {
        url: "https://oidc.test/token?api-version=2.0&audience=harness-cloud",
        authorization: "bearer request-token",
      },
    ]);
  });

  test("refreshes the token when it is near expiry", async () => {
    const soon = jwt(Math.floor(Date.now() / 1000) + 30);
    const later = jwt(Math.floor(Date.now() / 1000) + 600);
    const { calls, fetch } = mockEndpoint([soon, later]);
    const token = githubOidcToken({ env: ENV, fetch });
    expect(await token()).toBe(soon);
    expect(await token()).toBe(later);
    expect(calls).toHaveLength(2);
  });

  test("fails clearly without the request variables or on refusal", async () => {
    await expect(githubOidcToken({ env: {} })()).rejects.toThrow("id-token: write");
    const fetch = async () => new Response("no", { status: 403 });
    await expect(githubOidcToken({ env: ENV, fetch })()).rejects.toThrow("403");
  });

  test("resolveSyncConfig selects it and the client sends it as the Bearer token", async () => {
    const value = jwt(Math.floor(Date.now() / 1000) + 600);
    const config = resolveSyncConfig({
      agentDir: "/nonexistent",
      env: { ...ENV, CHEALT_SYNC_URL: "https://sync.test", CHEALT_SYNC_AUTH: "github-oidc" },
    });
    expect(config.url).toBe("https://sync.test");
    expect(typeof config.token).toBe("function");

    const seen = [];
    const fetch = async (url, init) => {
      if (String(url).startsWith("https://oidc.test")) {
        return Response.json({ value });
      }
      seen.push(init.headers.authorization);
      return Response.json({}, { status: 404 });
    };
    const token = githubOidcToken({ env: ENV, fetch });
    const client = createSyncClient({ url: "https://sync.test", token, fetch });
    expect(await client.status("s1")).toBeUndefined();
    expect(seen).toEqual([`Bearer ${value}`]);
  });
});
