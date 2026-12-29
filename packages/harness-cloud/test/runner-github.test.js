import { describe, expect, test } from "bun:test";
import { COOKIE_NAME, sha256, sign } from "../src/auth.js";
import { createTestCloud } from "./fakes.js";

const HOUR = 60 * 60 * 1000;
const APP = {
  GITHUB_RUNNER_APP_CLIENT_ID: "runner-client",
  GITHUB_RUNNER_APP_SLUG: "harness-runner",
  GITHUB_RUNNER_APP_CLIENT_SECRET: "runner-secret",
  UI_ORIGIN: "https://ui.test",
};
const RUNNER = {
  kind: "github",
  label: "CI",
  config: { repository: "chealt/pi", workflow: "continue.yml" },
};

/** Alice's cloud, with a session to continue, and GitHub granting `access-N`. */
const setup = async ({
  env = APP,
  dispatch = async () => {},
  verify = async () => {},
  api = () => undefined,
  storeSecret = async () => {},
} = {}) => {
  const clock = { now: Date.parse("2026-01-01T00:00:00Z") };
  const github = { granted: 0, revoked: [], verified: [], dispatched: [], stored: [], opened: [] };
  const cloud = createTestCloud({
    env,
    now: () => clock.now,
    fetch: async (url, { method = "GET", body } = {}) => {
      const { pathname, searchParams } = new URL(url);
      const answer = api(pathname, searchParams);
      if (answer !== undefined) {
        return answer;
      }
      if (pathname === "/login/oauth/access_token") {
        expect(JSON.parse(body)).toMatchObject({
          client_id: "runner-client",
          client_secret: "runner-secret",
        });
        github.granted += 1;
        return Response.json({
          access_token: `access-${github.granted}`,
          refresh_token: `refresh-${github.granted}`,
          expires_in: 8 * 3600,
        });
      }
      if (pathname === "/user/installations") {
        return Response.json({ total_count: 1 });
      }
      if (method === "DELETE" && pathname === "/applications/runner-client/token") {
        github.revoked.push(JSON.parse(body).access_token);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected ${method} ${url}`);
    },
    verifiers: {
      github: async ({ secret }) => {
        github.verified.push(secret);
        await verify();
      },
    },
    repositorySetup: {
      openPullRequest: async ({ config, secret }) => {
        github.opened.push(secret);
        return `https://github.com/${config.repository}/pull/7`;
      },
      storeSecret: async (secret) => {
        await storeSecret();
        github.stored.push(secret);
      },
    },
    dispatchers: {
      github: async ({ secret }) => {
        github.dispatched.push(secret);
        await dispatch();
      },
    },
  });
  cloud.env.DB.raw
    .query(
      "INSERT INTO sessions (owner, id, sequence, updated_at) VALUES ('user:alice', 's1', 1, 0)"
    )
    .run();
  const call = async (path, { method = "GET", body, as = "alice", token } = {}) => {
    const cookie = `${COOKIE_NAME}=${await sign("test-secret", { user: as }, { now: clock.now })}`;
    const response = await cloud.fetch(
      new Request(`https://cloud.test/v1${path}`, {
        method,
        headers: {
          ...(token === undefined ? { cookie } : { authorization: `Bearer ${token}` }),
          "content-type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    );
    return { status: response.status, body: await response.json() };
  };
  const connect = async () => {
    const { body } = await call("/runners/github/connect", { method: "POST" });
    const state = new URL(body.url).searchParams.get("state");
    return call("/runners/github/callback", { method: "POST", body: { code: "code", state } });
  };
  const add = (extra = { connection: "app" }) =>
    call("/runners", { method: "POST", body: { ...RUNNER, ...extra } });
  const continueOn = (runnerId) =>
    call("/sessions/s1/continue", { method: "POST", body: { runnerId } });
  return { cloud, clock, github, call, connect, add, continueOn };
};

describe("connecting GitHub for runners", () => {
  test("is unavailable until its app is configured, whatever the issue trackers' is", async () => {
    const { call } = await setup({
      env: {
        UI_ORIGIN: "https://ui.test",
        GITHUB_APP_CLIENT_ID: "client",
        GITHUB_APP_SLUG: "harness",
        GITHUB_APP_CLIENT_SECRET: "secret",
      },
    });
    expect((await call("/runners/github/connect")).body).toEqual({
      available: false,
      connected: false,
      lapsed: false,
    });
    expect((await call("/runners/github/connect", { method: "POST" })).status).toBe(501);
  });

  test("connects apart from the issue trackers, and never answers the token", async () => {
    const { call, cloud, connect } = await setup();
    const { body } = await call("/runners/github/connect", { method: "POST" });
    const url = new URL(body.url);
    expect(url.searchParams.get("client_id")).toBe("runner-client");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://ui.test/auth/github/runners/callback"
    );
    const state = url.searchParams.get("state");
    const finish = { method: "POST", body: { code: "code", state } };
    expect((await call("/runners/github/callback", { ...finish, as: "bob" })).status).toBe(400);

    expect(await connect()).toEqual({ status: 200, body: {} });
    expect((await call("/runners/github/connect")).body).toEqual({
      available: true,
      installUrl: "https://github.com/apps/harness-runner/installations/new",
      connected: true,
      lapsed: false,
    });
    expect((await call("/issue-sources")).body).toEqual([]);
    expect(
      cloud.env.DB.raw.query("SELECT secret FROM runner_github_connections").get().secret
    ).toStartWith("v1.");
  });

  test("only a signed-in user connects, not a device", async () => {
    const { call, cloud } = await setup();
    cloud.env.DB.raw
      .query(
        "INSERT INTO tokens (id, hash, owner, kind, label, created_at) VALUES ('t', ?, 'user:alice', 'device', 'mac', 0)"
      )
      .run(await sha256("chs_mac"));
    const options = { method: "POST", token: "chs_mac" };
    expect((await call("/runners/github/connect", options)).status).toBe(403);
  });
});

describe("the repositories to add a runner for", () => {
  const repository = (name, extra) => ({
    full_name: `chealt/${name}`,
    pushed_at: "2026-01-01T00:00:00Z",
    permissions: { push: true },
    ...extra,
  });

  test("are those of every installation the user can write to, the last pushed first", async () => {
    const many = Array.from({ length: 100 }, (_, index) => repository(`old-${index}`));
    const { call, connect } = await setup({
      api: (pathname, query) => {
        if (pathname === "/user/installations") {
          return Response.json({
            total_count: 3,
            installations: [{ id: 1 }, { id: 2 }, { id: 3, suspended_at: "2026-01-01T00:00:00Z" }],
          });
        }
        if (pathname === "/user/installations/1/repositories") {
          return Response.json({
            repositories:
              query.get("page") === "1"
                ? many
                : [repository("new", { pushed_at: "2026-01-03T00:00:00Z" })],
          });
        }
        if (pathname === "/user/installations/2/repositories") {
          return Response.json({
            repositories: [
              repository("other", { pushed_at: "2026-01-02T00:00:00Z" }),
              repository("archived", { archived: true }),
              repository("read-only", { permissions: { push: false } }),
              repository("no-permissions", { permissions: undefined }),
            ],
          });
        }
        return undefined;
      },
    });
    await connect();
    const { status, body } = await call("/runners/github/repositories");
    expect(status).toBe(200);
    expect(body.repositories).toHaveLength(102);
    expect(body.repositories.slice(0, 3)).toEqual(["chealt/new", "chealt/other", "chealt/old-0"]);
  });

  test("need the connection, which lapses when GitHub refuses it", async () => {
    let refuse = false;
    const { call, connect } = await setup({
      api: () => (refuse ? new Response("{}", { status: 401 }) : undefined),
    });
    const missing = await call("/runners/github/repositories");
    expect(missing.status).toBe(502);
    expect(missing.body.error).toContain("GitHub is not connected");
    await connect();
    refuse = true;
    expect((await call("/runners/github/repositories")).status).toBe(502);
    expect((await call("/runners/github/connect")).body).toMatchObject({
      connected: false,
      lapsed: true,
    });
  });
});

describe("setting up a runner's repository", () => {
  const missing = async () => {
    throw Object.assign(new Error("not found"), { status: 404 });
  };

  test("stores the token, and waits for the workflow's pull request to merge", async () => {
    let merged = false;
    const { call, clock, github, connect, add, continueOn } = await setup({
      verify: async () => (merged ? undefined : missing()),
    });
    await connect();
    const { status, body } = await add({ connection: "app", setup: true });
    expect(status).toBe(201);
    expect(body).toMatchObject({
      available: false,
      reason: "Merge the pull request that adds its workflow",
      pullRequest: "https://github.com/chealt/pi/pull/7",
      setup: { secretStored: true },
    });
    expect(body.token).toBeUndefined();
    expect(github.stored).toEqual([
      {
        config: RUNNER.config,
        secret: "access-1",
        name: "CHEALT_SYNC_TOKEN",
        value: expect.stringMatching(/^chs_/),
      },
    ]);
    expect((await continueOn(body.id)).status).toBe(409);

    merged = true;
    clock.now += 60 * 1000;
    const [listed] = (await call("/runners")).body;
    expect(listed.available).toBe(true);
    expect(listed.pullRequest).toBeUndefined();
    expect((await continueOn(body.id)).body.state).toBe("dispatched");
  });

  test("opens no pull request for a workflow that is there", async () => {
    const { github, connect, add } = await setup();
    await connect();
    expect((await add({ connection: "app", setup: true })).body.available).toBe(true);
    expect(github.opened).toEqual([]);
    expect(github.stored).toHaveLength(1);
  });

  test("answers the token when GitHub does not store it", async () => {
    const { connect, add } = await setup({
      storeSecret: async () => {
        throw new Error("the token lacks the permission");
      },
    });
    await connect();
    const { status, body } = await add({ connection: "app", setup: true });
    expect(status).toBe(201);
    expect(body.setup).toEqual({ secretStored: false, error: "the token lacks the permission" });
    expect(body.token).toStartWith("chs_");
  });

  test("is only for the GitHub connection", async () => {
    const { add } = await setup();
    expect((await add({ secret: "github_pat_pasted", setup: true })).status).toBe(400);
  });
});

describe("runners on the GitHub connection", () => {
  test("need the connection, and only a github runner has one", async () => {
    const { add, connect } = await setup();
    const missing = await add();
    expect(missing.status).toBe(400);
    expect(missing.body.error).toContain("GitHub is not connected");
    await connect();
    const other = await add({
      kind: "cloudflare",
      config: { url: "https://w.test" },
      connection: "app",
    });
    expect(other.status).toBe(400);
  });

  test("start their jobs with the connection's token, renewed when it expired", async () => {
    const { clock, github, connect, add, continueOn } = await setup();
    await connect();
    const { status, body } = await add();
    expect(status).toBe(201);
    expect(body).toMatchObject({ connection: "app", hasSecret: false, available: true });
    expect(body.tokenSecret).toBe("CHEALT_SYNC_TOKEN");
    expect(github.verified).toEqual(["access-1"]);
    clock.now += 8 * HOUR;
    expect((await continueOn(body.id)).body.state).toBe("dispatched");
    expect(github.dispatched).toEqual(["access-2"]);
  });

  test("aren't added when the app can't see the workflow", async () => {
    const { call, connect, add } = await setup({
      verify: async () => {
        throw new Error("not found");
      },
    });
    await connect();
    const { status, body } = await add();
    expect(status).toBe(400);
    expect(body.error).toContain("the app is installed on chealt/pi");
    expect((await call("/runners")).body).toEqual([]);
  });

  test("are unavailable once GitHub refuses the connection, until it is made again", async () => {
    const { call, connect, add, continueOn } = await setup({
      dispatch: async () => {
        throw Object.assign(new Error("the token is invalid"), { refused: true });
      },
    });
    await connect();
    const { body: runner } = await add();
    expect((await continueOn(runner.id)).body.state).toBe("failed");
    expect((await call("/runners")).body[0]).toMatchObject({
      available: false,
      reason: expect.stringContaining("lapsed"),
    });
    expect((await call("/runners/github/connect")).body).toMatchObject({
      connected: false,
      lapsed: true,
    });
    expect((await continueOn(runner.id)).status).toBe(409);
    await connect();
    expect((await call("/runners")).body[0].available).toBe(true);
  });

  test("an existing runner switches over and back, keeping its API token", async () => {
    const { cloud, call, connect, add, continueOn, github } = await setup();
    const { body: runner } = await add({ secret: "github_pat_pasted" });
    expect(runner.connection).toBe("token");
    await connect();
    const patch = (body) => call(`/runners/${runner.id}`, { method: "PATCH", body });
    expect((await patch({ connection: "app" })).body).toMatchObject({
      connection: "app",
      hasSecret: false,
      available: true,
    });
    await continueOn(runner.id);
    expect(github.dispatched).toEqual(["access-1"]);
    expect((await patch({ secret: "github_pat_other" })).body).toMatchObject({
      connection: "token",
      hasSecret: true,
    });
    expect(
      cloud.env.DB.raw.query("SELECT COUNT(*) AS n FROM tokens WHERE revoked_at IS NULL").get().n
    ).toBe(1);
  });

  test("disconnecting revokes the token and makes them unavailable", async () => {
    const { call, connect, add, github } = await setup();
    await connect();
    await add();
    await call("/runners/github/connect", { method: "DELETE" });
    expect(github.revoked).toEqual(["access-1"]);
    expect((await call("/runners")).body[0]).toMatchObject({
      available: false,
      reason: expect.stringContaining("not connected"),
    });
  });
});
