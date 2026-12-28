import { describe, expect, test } from "bun:test";
import { COOKIE_NAME, sign } from "../src/auth.js";
import { createTestCloud } from "./fakes.js";

const HOUR = 60 * 60 * 1000;
const APP = {
  GITHUB_APP_CLIENT_ID: "client",
  GITHUB_APP_SLUG: "harness",
  GITHUB_APP_CLIENT_SECRET: "client-secret",
  UI_ORIGIN: "https://ui.test",
};

/**
 * GitHub's side of the app: a code or refresh token works once, and each
 * grant answers the next `access-N` and `refresh-N`, valid for 8 hours.
 */
const fakeGithub = () => {
  const github = { installed: true, down: false, granted: 0, refreshes: 0, revoked: [] };
  const usable = new Set(["code-1", "code-2"]);
  github.withdraw = () => usable.clear();
  github.fetch = async (url, { method = "GET", headers, body } = {}) => {
    if (github.down) {
      return new Response("unavailable", { status: 503 });
    }
    const { pathname } = new URL(url);
    if (pathname === "/login/oauth/access_token") {
      const grant = JSON.parse(body);
      expect(grant).toMatchObject({ client_id: "client", client_secret: "client-secret" });
      github.refreshes += grant.grant_type === "refresh_token" ? 1 : 0;
      if (!usable.delete(grant.refresh_token ?? grant.code)) {
        return Response.json({ error: "bad_refresh_token", error_description: "Bad token" });
      }
      github.granted += 1;
      usable.add(`refresh-${github.granted}`);
      return Response.json({
        access_token: `access-${github.granted}`,
        refresh_token: `refresh-${github.granted}`,
        expires_in: 8 * 3600,
      });
    }
    if (pathname === "/user/installations") {
      expect(headers.authorization).toBe(`Bearer access-${github.granted}`);
      return Response.json({ total_count: github.installed ? 1 : 0 });
    }
    if (method === "DELETE" && pathname === "/applications/client/token") {
      github.revoked.push(JSON.parse(body).access_token);
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected ${method} ${url}`);
  };
  return github;
};

const setup = async (env = APP) => {
  const clock = { now: Date.parse("2026-01-01T00:00:00Z") };
  const github = fakeGithub();
  const cloud = createTestCloud({ env, now: () => clock.now, fetch: github.fetch });
  const call = async (path, { method = "GET", body, as = "alice" } = {}) => {
    const session = await sign("test-secret", { user: as });
    const response = await cloud.fetch(
      new Request(`https://cloud.test/v1/issue-sources${path}`, {
        method,
        headers: { cookie: `${COOKIE_NAME}=${session}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    );
    return { status: response.status, body: await response.json() };
  };
  const start = async () => {
    const { body } = await call("/github/connect", { method: "POST" });
    return new URL(body.url);
  };
  const finish = (state, { code = "code-1", as } = {}) =>
    call("/github/callback", { method: "POST", body: { code, state }, as });
  const connect = async (code) => finish((await start()).searchParams.get("state"), { code });
  return { cloud, clock, github, call, start, finish, connect };
};

describe("connecting GitHub", () => {
  test("is unavailable until the app is configured", async () => {
    const { call } = await setup({ ...APP, GITHUB_APP_CLIENT_SECRET: "" });
    expect((await call("/github/connect")).body).toEqual({ available: false });
    expect((await call("/github/connect", { method: "POST" })).status).toBe(501);
  });

  test("authorizes on GitHub, and keeps the token sealed", async () => {
    const { cloud, call, start, finish } = await setup();
    expect((await call("/github/connect")).body).toEqual({
      available: true,
      installUrl: "https://github.com/apps/harness/installations/new",
    });
    const url = await start();
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("client");
    expect(url.searchParams.get("redirect_uri")).toBe("https://ui.test/auth/github/callback");

    expect(await finish(url.searchParams.get("state"))).toEqual({ status: 200, body: {} });
    expect((await call("")).body).toMatchObject([
      { source: "github", connection: "app", lapsed: false },
    ]);
    expect(JSON.stringify((await call("")).body)).not.toContain("access-1");
    expect(cloud.env.DB.raw.query("SELECT secret FROM issue_sources").get().secret).toStartWith(
      "v1."
    );
    expect((await call("/credentials")).body).toEqual([
      { source: "github", config: {}, connection: "app", secret: "access-1" },
    ]);
  });

  test("sends the user on to pick repositories when the app isn't installed", async () => {
    const { github, connect } = await setup();
    github.installed = false;
    expect((await connect()).body).toEqual({
      installUrl: "https://github.com/apps/harness/installations/new",
    });
  });

  test("a state works once, for ten minutes, and only for who started it", async () => {
    const { clock, call, start, finish } = await setup();
    const state = (await start()).searchParams.get("state");
    expect((await finish(state, { as: "bob" })).status).toBe(400);
    expect((await finish("made-up")).status).toBe(400);
    expect((await finish(state)).status).toBe(200);
    expect((await finish(state, { code: "code-2" })).status).toBe(400);
    const late = (await start()).searchParams.get("state");
    clock.now += 10 * 60 * 1000;
    expect((await finish(late, { code: "code-2" })).status).toBe(400);
    expect((await call("", { as: "bob" })).body).toEqual([]);
  });

  test("a code GitHub refuses connects nothing", async () => {
    const { call, connect } = await setup();
    expect((await connect("made-up")).status).toBe(502);
    expect((await call("")).body).toEqual([]);
  });

  test("concurrent readers refresh an expired token once", async () => {
    const { clock, github, call, connect } = await setup();
    await connect();
    clock.now += 8 * HOUR;
    const answers = await Promise.all([call("/credentials"), call("/credentials")]);
    expect(answers.map(({ body }) => body[0].secret)).toEqual(["access-2", "access-2"]);
    expect(github.refreshes).toBe(1);
    // And the new refresh token works the next time.
    clock.now += 8 * HOUR;
    expect((await call("/credentials")).body[0].secret).toBe("access-3");
  });

  test("a refused refresh lapses the connection, until the user connects again", async () => {
    const { clock, github, call, connect } = await setup();
    await call("/linear", { method: "PUT", body: { config: {}, secret: "lin_api" } });
    await connect();
    github.withdraw();
    clock.now += 8 * HOUR;
    const { body } = await call("/credentials");
    expect(body[0]).toMatchObject({ source: "github", secret: "" });
    expect(body[0].error).toContain("connect GitHub again");
    expect(body[1]).toMatchObject({ source: "linear", secret: "lin_api" });
    expect((await call("")).body[0].lapsed).toBe(true);
    await call("/credentials");
    expect(github.refreshes).toBe(1);
  });

  test("an outage at GitHub doesn't lapse the connection", async () => {
    const { clock, github, call, connect } = await setup();
    await connect();
    github.down = true;
    // Nearly expired: the current token still works.
    clock.now += 8 * HOUR - 60_000;
    expect((await call("/credentials")).body[0].secret).toBe("access-1");
    clock.now += 60_000;
    expect((await call("/credentials")).body[0]).toMatchObject({ secret: "" });
    github.down = false;
    expect((await call("/credentials")).body[0].secret).toBe("access-2");
  });

  test("disconnecting, or pasting a token instead, revokes the app's", async () => {
    const { github, call, connect } = await setup();
    await connect();
    const config = { repositories: "chealt/pi" };
    expect((await call("/github", { method: "PUT", body: { config } })).status).toBe(400);
    await call("/github", { method: "PUT", body: { config, secret: "ghp_pasted" } });
    expect(github.revoked).toEqual(["access-1"]);
    expect((await call("/credentials")).body[0]).toMatchObject({
      connection: "token",
      secret: "ghp_pasted",
    });
    await connect("code-2");
    await call("/github", { method: "DELETE" });
    expect(github.revoked).toEqual(["access-1", "access-2"]);
    expect((await call("")).body).toEqual([]);
  });
});
