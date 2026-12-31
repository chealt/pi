import { describe, expect, test } from "bun:test";
import { COOKIE_NAME, sign } from "../src/auth.js";
import { createTestCloud } from "./fakes.js";

const BASE = "https://cloud.test";

/** A cloud with alice's and bob's cookies, and a device token of alice's. */
const setup = async () => {
  const cloud = createTestCloud();
  const cookieOf = async (user) => `${COOKIE_NAME}=${await sign("test-secret", { user })}`;
  const cookies = { alice: await cookieOf("alice"), bob: await cookieOf("bob") };
  const call = async (path, { method = "GET", body, as = "alice", token } = {}) => {
    const response = await cloud.fetch(
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          ...(token === undefined ? { cookie: cookies[as] } : { authorization: `Bearer ${token}` }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    );
    return { status: response.status, body: await response.json() };
  };
  return { cloud, call };
};

const github = { config: { repositories: "chealt/pi, chealt/harness" }, secret: "ghp_secret" };

describe("issue sources", () => {
  test("a user saves a tracker, lists it without its token, and the UI reads the token", async () => {
    const { cloud, call } = await setup();
    const saved = await call("/v1/issue-sources/github", { method: "PUT", body: github });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      source: "github",
      config: { repositories: "chealt/pi, chealt/harness" },
      hasSecret: true,
    });
    expect(JSON.stringify(saved.body)).not.toContain("ghp_secret");

    const listed = await call("/v1/issue-sources");
    expect(listed.body).toEqual([saved.body]);
    expect(JSON.stringify(listed.body)).not.toContain("ghp_secret");

    const stored = cloud.env.DB.raw.query("SELECT secret FROM issue_sources").get();
    expect(stored.secret).toStartWith("v1.");
    expect(stored.secret).not.toContain("ghp_secret");

    expect((await call("/v1/issue-sources/credentials")).body).toEqual([
      {
        source: "github",
        config: { repositories: "chealt/pi, chealt/harness" },
        connection: "token",
        secret: "ghp_secret",
      },
    ]);
  });

  test("saving without a token keeps the saved one; disconnecting removes it", async () => {
    const { call } = await setup();
    await call("/v1/issue-sources/github", { method: "PUT", body: github });
    await call("/v1/issue-sources/github", {
      method: "PUT",
      body: { config: { repositories: "chealt/pi" } },
    });
    expect((await call("/v1/issue-sources/credentials")).body).toEqual([
      {
        source: "github",
        config: { repositories: "chealt/pi" },
        connection: "token",
        secret: "ghp_secret",
      },
    ]);
    expect((await call("/v1/issue-sources/github", { method: "DELETE" })).body).toEqual({
      source: "github",
      deleted: true,
    });
    expect((await call("/v1/issue-sources")).body).toEqual([]);
  });

  test("each source's settings are checked", async () => {
    const { call } = await setup();
    const put = (source, body) => call(`/v1/issue-sources/${source}`, { method: "PUT", body });
    expect((await put("linear", { config: {} })).body.error).toBe("Add the tracker's token");
    expect((await put("github", { config: { repositories: "pi" }, secret: "t" })).status).toBe(400);
    for (const repositories of ["./pi", "chealt/..", "chealt/pi, ../other", "chealt/."]) {
      expect((await put("github", { config: { repositories }, secret: "t" })).body.error).toBe(
        "repositories must be owner/name, separated by commas"
      );
    }
    for (const baseUrl of ["http://x", "https://acme.atlassian.net extra", "https://a:b@x"]) {
      expect(
        (await put("jira", { config: { baseUrl, email: "a@b.c" }, secret: "t" })).body.error
      ).toBe("baseUrl must be your Jira site's https URL");
    }
    const jira = await put("jira", {
      config: { baseUrl: "https://acme.atlassian.net/", email: "ada@acme.dev", project: "" },
      secret: "jira-token",
    });
    expect(jira.body.config).toEqual({
      baseUrl: "https://acme.atlassian.net",
      email: "ada@acme.dev",
    });
    const linear = await put("linear", { config: { team: "ENG" }, secret: "lin_api" });
    expect(linear.body.config).toEqual({ team: "ENG" });
    expect((await put("trello", { config: {}, secret: "t" })).status).toBe(404);
  });

  test("only the signed-in user reaches their own trackers", async () => {
    const { cloud, call } = await setup();
    await call("/v1/issue-sources/github", { method: "PUT", body: github });
    expect((await call("/v1/issue-sources", { as: "bob" })).body).toEqual([]);
    expect((await call("/v1/issue-sources/credentials", { as: "bob" })).body).toEqual([]);

    const { sha256 } = await import("../src/auth.js");
    cloud.env.DB.raw
      .query(
        "INSERT INTO tokens (id, hash, owner, kind, label, created_at) VALUES ('tok', ?, 'user:alice', 'device', 'laptop', 0)"
      )
      .run(await sha256("chs_laptop"));
    const asDevice = await call("/v1/issue-sources/credentials", { token: "chs_laptop" });
    expect(asDevice.status).toBe(403);
    const anonymous = await cloud.fetch(new Request(`${BASE}/v1/issue-sources`));
    expect(anonymous.status).toBe(401);
  });
});
