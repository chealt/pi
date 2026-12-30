import { afterEach, describe, expect, jest, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ObservableSessionStore } from "@chealt/harness-server";
import {
  MemorySessionStore,
  appendArtifacts,
  readArtifacts,
} from "@chealt/harness-store/interface";
import {
  SyncError,
  createMemorySyncServer,
  createSyncClient,
  detectOrigin,
  deviceLogin,
  resolveSyncConfig,
  sessionMetadata,
  uncommittedCodeWarning,
  startContinuousSync,
} from "../index.js";

const URL_BASE = "https://sync.test";

const header = (id = "s1") => ({ type: "session", id, cwd: "/project", version: 3 });
const entry = (n, extra = {}) => ({
  type: "message",
  id: `e${n}`,
  message: { role: "user" },
  ...extra,
});
const log = (count, id = "s1") => [
  header(id),
  ...Array.from({ length: count }, (_, n) => entry(n)),
];

const setup = ({ token = "secret", batchSize, wrap } = {}) => {
  const server = createMemorySyncServer({ token, pageSize: 3 });
  const requests = [];
  const fetch = async (url, init) => {
    const request = new Request(url, init);
    requests.push(request);
    return (wrap ?? ((handler) => handler))(server.fetch)(request);
  };
  const client = createSyncClient({
    url: `${URL_BASE}/`,
    token,
    origin: { runtime: "local", host: "mac" },
    fetch,
    batchSize,
  });
  return { server, client, requests };
};

const posts = (requests) => requests.filter((request) => request.method === "POST").length;

describe("push", () => {
  test("pushes a session in batches with its metadata", async () => {
    const { server, client, requests } = setup({ batchSize: 2 });
    const entries = log(4);
    expect(await client.push("s1", entries)).toEqual({ sequence: 5, pushed: 5 });
    expect(posts(requests)).toBe(3);
    expect(server.sessions.get("s1").entries).toEqual(entries);
    expect(server.sessions.get("s1").metadata).toMatchObject({
      cwd: "/project",
      origin: { runtime: "local", host: "mac" },
      status: "active",
    });
  });

  test("replays are no-ops", async () => {
    const { server, client, requests } = setup();
    await client.push("s1", log(3));
    const before = posts(requests);
    expect(await client.push("s1", log(3))).toEqual({ sequence: 4, pushed: 0 });
    expect(posts(requests)).toBe(before);
    expect(server.sessions.get("s1").entries).toHaveLength(4);
  });

  test("an ended session is marked idle even without new entries", async () => {
    const { server, client, requests } = setup();
    await client.push("s1", log(3));
    expect(server.sessions.get("s1").metadata.status).toBe("active");
    const before = posts(requests);
    expect(await client.pushStore({ read: () => log(3) }, ["s1"], { ended: true })).toEqual([
      { id: "s1", sequence: 4, pushed: 0 },
    ]);
    expect(posts(requests)).toBe(before + 1);
    expect(server.sessions.get("s1").entries).toHaveLength(4);
    expect(server.sessions.get("s1").metadata.status).toBe("idle");
  });

  test("the server ignores entries it already has", async () => {
    const { server } = setup();
    const send = (from, entries) =>
      server.fetch(
        new Request(`${URL_BASE}/v1/sync/sessions/s1/entries`, {
          method: "POST",
          headers: { authorization: "Bearer secret" },
          body: JSON.stringify({ from, entries }),
        })
      );
    await send(0, log(2));
    const response = await send(1, log(3).slice(1));
    expect(await response.json()).toEqual({ sequence: 4 });
    expect(server.sessions.get("s1").entries).toEqual(log(3));
    expect((await send(9, [entry(9)])).status).toBe(409);
  });

  test("resumes after an interruption", async () => {
    let failAfter = 1;
    const { server, client } = setup({
      batchSize: 2,
      wrap: (handler) => async (request) => {
        if (request.method === "POST" && failAfter-- <= 0) {
          throw new Error("connection reset");
        }
        return handler(request);
      },
    });
    const entries = log(5);
    const error = await client.push("s1", entries).catch((caught) => caught);
    expect(error).toBeInstanceOf(SyncError);
    expect(error.retryable).toBe(true);
    expect(server.sessions.get("s1").entries).toHaveLength(2);
    failAfter = Infinity;
    expect(await client.push("s1", entries)).toEqual({ sequence: 6, pushed: 4 });
    expect(server.sessions.get("s1").entries).toEqual(entries);
  });

  test("rejects a diverging session with the same id", async () => {
    const { server, client } = setup();
    await client.push("s1", log(3));
    const diverged = [...log(2), entry(9)];
    await expect(client.push("s1", diverged)).rejects.toMatchObject({
      code: "conflict",
      message: expect.stringContaining("diverged"),
    });
    await expect(client.push("s1", log(1))).rejects.toMatchObject({ code: "conflict" });
    await expect(client.push("s1", [...diverged, entry(10)])).rejects.toMatchObject({
      code: "conflict",
    });
    expect(server.sessions.get("s1").entries).toEqual(log(3));
  });

  test("reports a refused token", async () => {
    const other = createSyncClient({
      url: URL_BASE,
      token: "wrong",
      fetch: (url, init) =>
        createMemorySyncServer({ token: "secret" }).fetch(new Request(url, init)),
    });
    await expect(other.push("s1", log(1))).rejects.toMatchObject({
      code: "auth",
      retryable: false,
    });
  });

  test("pushStore pushes every session and collects errors", async () => {
    const { client } = setup();
    const store = new MemorySessionStore();
    store.write("a", log(1, "a"));
    store.write("b", log(2, "b"));
    await client.push("b", [header("b"), entry(7)]);
    const results = await client.pushStore(store);
    expect(results[0]).toEqual({ id: "a", sequence: 2, pushed: 2 });
    expect(results[1].error.code).toBe("conflict");
  });
});

describe("pull", () => {
  test("downloads a session into an empty store, in pages", async () => {
    const { client } = setup();
    await client.push("s1", log(7));
    const store = new MemorySessionStore();
    expect(await client.pull("s1", store)).toEqual({ sequence: 8, pulled: 8 });
    expect(store.read("s1")).toEqual(log(7));
  });

  test("appends to a local prefix and refuses a diverged copy", async () => {
    const { client } = setup();
    await client.push("s1", log(4));
    const store = new MemorySessionStore();
    store.write("s1", log(2));
    expect(await client.pull("s1", store)).toEqual({ sequence: 5, pulled: 2 });
    expect(store.read("s1")).toEqual(log(4));

    store.write("s1", [...log(1), entry(9)]);
    await expect(client.pull("s1", store)).rejects.toMatchObject({ code: "conflict" });
  });
});

afterEach(() => {
  jest.useRealTimers();
});

describe("continuous sync", () => {
  test("pushes committed entries in the background, debounced", async () => {
    jest.useFakeTimers();
    const { server, client, requests } = setup();
    const store = new ObservableSessionStore(new MemorySessionStore());
    const sync = startContinuousSync({ client, store, debounceMs: 10 });
    store.write("s1", [header()]);
    store.append("s1", entry(0));
    store.append("s1", entry(1));
    expect(requests).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(40);
    expect(server.sessions.get("s1").entries).toEqual(log(2));
    expect(posts(requests)).toBe(1);
    store.append("s1", entry(2));
    await sync.stop();
    expect(server.sessions.get("s1").entries).toEqual(log(3));
  });

  test("retries with backoff while the server is down", async () => {
    jest.useFakeTimers();
    let down = true;
    const { server, client } = setup({
      wrap: (handler) => async (request) =>
        down ? new Response("{}", { status: 503 }) : handler(request),
    });
    const errors = [];
    const store = new ObservableSessionStore(new MemorySessionStore());
    const sync = startContinuousSync({
      client,
      store,
      debounceMs: 5,
      minBackoffMs: 5,
      onError: (error) => errors.push(error),
    });
    store.write("s1", log(1));
    await jest.advanceTimersByTimeAsync(30);
    expect(errors.length).toBeGreaterThan(0);
    expect(server.sessions.has("s1")).toBe(false);
    down = false;
    await jest.advanceTimersByTimeAsync(60);
    expect(server.sessions.get("s1").entries).toEqual(log(1));
    await sync.stop();
  });
});

describe("metadata and origin", () => {
  test("records the effective config and status", () => {
    const entries = [
      header(),
      { type: "model_change", id: "m", provider: "faux", modelId: "plain" },
      { type: "thinking_level_change", id: "t", thinkingLevel: "high" },
      {
        type: "custom",
        id: "c",
        customType: "chealt-harness-config",
        data: { tools: { deny: ["bash"] } },
      },
      { type: "message", id: "a", message: { role: "assistant", stopReason: "stop" } },
    ];
    expect(sessionMetadata(entries, { runtime: "local" })).toEqual({
      cwd: "/project",
      origin: { runtime: "local" },
      model: "faux/plain",
      thinkingLevel: "high",
      tools: { deny: ["bash"] },
      status: "idle",
    });
  });

  test("flags a session whose last reply asks the user something", () => {
    const asked = (text) => [
      header(),
      {
        type: "message",
        id: "a",
        message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" },
      },
    ];
    expect(sessionMetadata(asked("Shall I open the PR?"), { runtime: "local" })).toMatchObject({
      status: "idle",
      waitingForUser: true,
    });
    expect(sessionMetadata(asked("Opened the PR."), { runtime: "local" })).not.toHaveProperty(
      "waitingForUser"
    );
  });

  test("records the session's token use and cost, left out without any", () => {
    const reply = (usage) => ({
      type: "message",
      id: `r${usage.input}`,
      message: { role: "assistant", stopReason: "stop", usage },
    });
    const entries = [
      header(),
      reply({ input: 10, output: 2, cacheRead: 50, cacheWrite: 0, cost: { total: 0.1 } }),
      reply({ input: 20, output: 3, cacheRead: 0, cacheWrite: 5, cost: { total: 0.2 } }),
    ];
    expect(sessionMetadata(entries, { runtime: "local" }).usage).toEqual({
      input: 30,
      output: 5,
      cacheRead: 50,
      cacheWrite: 5,
      cost: expect.closeTo(0.3),
    });
    expect(sessionMetadata(log(1), { runtime: "local" })).not.toHaveProperty("usage");
  });

  test("leaves artifacts out when the session recorded none", () => {
    expect(sessionMetadata(log(1), { runtime: "local" })).not.toHaveProperty("artifacts");
    expect(sessionMetadata(log(1), { runtime: "local" })).not.toHaveProperty("git");
  });

  test("records the last git state", () => {
    const state = (head, uncommitted) => ({
      type: "custom",
      id: head,
      customType: "chealt-harness-git-state",
      data: { remote: "git@github.com:o/r.git", branch: "main", head, uncommitted },
    });
    expect(
      sessionMetadata([header(), state("abc", 2), state("def", 0)], { runtime: "local" }).git
    ).toEqual({ remote: "git@github.com:o/r.git", branch: "main", head: "def", uncommitted: 0 });
  });

  test("warns about uncommitted code from the git state, else from the transcript", () => {
    const git = (uncommitted, branch = "main") => ({ git: { branch, head: "abc", uncommitted } });
    expect(uncommittedCodeWarning(git(3))).toEqual({
      source: "git",
      uncommitted: 3,
      message: "3 uncommitted files on main won't be carried over; commit and push them first.",
    });
    expect(uncommittedCodeWarning(git(1, null)).message).toBe(
      "1 uncommitted file won't be carried over; commit and push them first."
    );
    const edits = { toolCalls: [{ name: "edit" }, { name: "bash" }, { name: "write" }] };
    // A recorded clean tree wins over the transcript's edits.
    expect(uncommittedCodeWarning({ ...git(0), ...edits })).toBeUndefined();
    expect(uncommittedCodeWarning(edits)).toMatchObject({ source: "transcript", edits: 2 });
    expect(uncommittedCodeWarning({ toolCalls: [{ name: "read" }] })).toBeUndefined();
    expect(uncommittedCodeWarning(undefined)).toBeUndefined();
  });

  test("records tool calls in log order and artifact events", () => {
    const event = { kind: "pr", action: "created", ref: "o/r#1", toolCallId: "call-2" };
    const entries = [
      header(),
      {
        type: "message",
        id: "a1",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "hi" },
            { type: "toolCall", id: "call-1", name: "read", arguments: {} },
            { type: "toolCall", id: "call-2", name: "bash", arguments: {} },
          ],
        },
      },
      {
        type: "message",
        id: "u",
        message: { role: "user", content: [{ type: "toolCall", id: "x" }] },
      },
      {
        type: "message",
        id: "a2",
        message: { role: "assistant", content: [{ type: "toolCall", id: "call-3", name: "edit" }] },
      },
      { type: "custom", id: "e", customType: "session_artifact_events", data: { events: [event] } },
    ];
    const metadata = sessionMetadata(entries, { runtime: "local" });
    expect(metadata.toolCalls).toEqual([
      { name: "read", toolCallId: "call-1" },
      { name: "bash", toolCallId: "call-2" },
      { name: "edit", toolCallId: "call-3" },
    ]);
    expect(metadata.artifactEvents).toEqual([event]);
  });

  test("times each tool call by its message and its tool result", () => {
    const entries = [
      header(),
      {
        type: "message",
        id: "a",
        timestamp: "2026-01-01T00:00:00.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "call-1", name: "read", arguments: {} },
            { type: "toolCall", id: "call-2", name: "bash", arguments: {} },
          ],
        },
      },
      {
        type: "message",
        id: "r",
        timestamp: "2026-01-01T00:00:02.500Z",
        message: { role: "toolResult", toolCallId: "call-1", content: [] },
      },
    ];
    const start = Date.parse("2026-01-01T00:00:00.000Z");
    expect(sessionMetadata(entries, { runtime: "local" }).toolCalls).toEqual([
      { name: "read", toolCallId: "call-1", startedAt: start, endedAt: start + 2500 },
      // Still running: no end yet.
      { name: "bash", toolCallId: "call-2", startedAt: start },
    ]);
  });

  test("leaves tool calls and artifact events out when there are none", () => {
    const metadata = sessionMetadata(log(1), { runtime: "local" });
    expect(metadata).not.toHaveProperty("toolCalls");
    expect(metadata).not.toHaveProperty("artifactEvents");
  });

  test("artifacts survive a push and a pull", async () => {
    const { server, client } = setup();
    const local = new MemorySessionStore();
    local.write("s1", log(2));
    appendArtifacts(local, "s1", { commits: ["abc"], prs: [{ url: "https://x/pull/1" }] });
    await client.push("s1", local.read("s1"));
    appendArtifacts(local, "s1", { commits: ["abc", "def"], issues: ["https://x/issues/2"] });
    await client.push("s1", local.read("s1"));

    const expected = {
      commits: ["abc", "def"],
      issues: ["https://x/issues/2"],
      prs: [{ url: "https://x/pull/1" }],
    };
    expect(server.sessions.get("s1").metadata.artifacts).toEqual(expected);
    expect((await client.status("s1")).metadata.artifacts).toEqual(expected);

    const pulled = new MemorySessionStore();
    await client.pull("s1", pulled);
    expect(readArtifacts(pulled, "s1")).toEqual(expected);
  });

  test("a server without artifacts in its metadata still syncs", async () => {
    const { server, client } = setup();
    const local = new MemorySessionStore();
    local.write("s1", log(1));
    appendArtifacts(local, "s1", { commits: ["abc"] });
    await client.push("s1", local.read("s1"), { metadata: { cwd: "/project" } });
    expect(server.sessions.get("s1").metadata.artifacts).toBeUndefined();
    const pulled = new MemorySessionStore();
    await client.pull("s1", pulled);
    expect(readArtifacts(pulled, "s1").commits).toEqual(["abc"]);
  });

  test("detects GitHub Actions", () => {
    const env = {
      GITHUB_ACTIONS: "true",
      GITHUB_REPOSITORY: "chealt/pi",
      GITHUB_RUN_ID: "42",
      RUNNER_NAME: "r",
    };
    expect(detectOrigin(env)).toEqual({
      runtime: "github-actions",
      host: "r",
      repo: "chealt/pi",
      runId: "42",
    });
    expect(
      detectOrigin(
        { BITBUCKET_BUILD_NUMBER: "7", BITBUCKET_REPO_FULL_NAME: "chealt/pi" },
        { host: "pipeline" }
      )
    ).toEqual({ runtime: "bitbucket-pipelines", host: "pipeline", repo: "chealt/pi", runId: "7" });
    expect(detectOrigin({ BITBUCKET_BUILD_NUMBER: "7" }, { host: "mac" })).toEqual({
      runtime: "local",
      host: "mac",
    });
    expect(detectOrigin({}, { host: "mac" })).toEqual({ runtime: "local", host: "mac" });
    expect(detectOrigin({}, { runtime: "cloudflare" })).toEqual({
      runtime: "cloudflare",
      host: undefined,
    });
  });

  test("Bitbucket Pipelines syncs only with CHEALT_SYNC_TOKEN", () => {
    const env = { BITBUCKET_BUILD_NUMBER: "7", BITBUCKET_REPO_FULL_NAME: "chealt/pi" };
    const agentDir = mkdtempSync(join(tmpdir(), "sync-bb-"));
    expect(
      resolveSyncConfig({ agentDir, env: { ...env, CHEALT_SYNC_URL: URL_BASE } })
    ).toBeUndefined();
    expect(
      resolveSyncConfig({
        agentDir,
        env: { ...env, CHEALT_SYNC_URL: URL_BASE, CHEALT_SYNC_TOKEN: "chs_bb" },
      })
    ).toEqual({ url: URL_BASE, token: "chs_bb" });
  });

  test("GitHub Actions syncs only with CHEALT_SYNC_TOKEN", () => {
    const env = { GITHUB_ACTIONS: "true", CHEALT_SYNC_URL: URL_BASE };
    const agentDir = mkdtempSync(join(tmpdir(), "sync-ci-"));
    expect(resolveSyncConfig({ agentDir, env })).toBeUndefined();
    expect(resolveSyncConfig({ agentDir, env: { ...env, CHEALT_SYNC_TOKEN: "chs_ci" } })).toEqual({
      url: URL_BASE,
      token: "chs_ci",
    });
  });
});

describe("device login", () => {
  test("polls until the code is approved, slowing down when asked", async () => {
    const polls = [];
    const sleeps = [];
    const answers = [
      [400, { code: "authorization_pending" }],
      [400, { code: "slow_down" }],
      [200, { token: "chs_x", tokenId: "t1", userId: "u1", deviceId: 3 }],
    ];
    const fetch = async (url, init) => {
      if (String(url).endsWith("/v1/auth/device")) {
        expect(JSON.parse(init.body)).toEqual({ label: "mac" });
        return Response.json({
          deviceCode: "dc",
          userCode: "ABCD-EFGH",
          verificationUri: `${URL_BASE}/device`,
          verificationUriComplete: `${URL_BASE}/device?code=ABCD-EFGH`,
          interval: 1,
        });
      }
      polls.push(JSON.parse(init.body));
      const [status, body] = answers.shift();
      return Response.json(body, { status });
    };
    let shown;
    const result = await deviceLogin({
      url: `${URL_BASE}/`,
      label: "mac",
      fetch,
      sleep: async (ms) => sleeps.push(ms),
      onCode: (code) => {
        shown = code;
      },
    });
    expect(result).toEqual({ token: "chs_x", tokenId: "t1", userId: "u1", deviceId: 3 });
    expect(shown.userCode).toBe("ABCD-EFGH");
    expect(polls).toEqual([{ deviceCode: "dc" }, { deviceCode: "dc" }, { deviceCode: "dc" }]);
    expect(sleeps).toEqual([1000, 1000, 6000]);
  });

  test("leaves out a user id and device id the server does not return", async () => {
    const fetch = async (url) =>
      String(url).endsWith("/device")
        ? Response.json({ deviceCode: "dc", userCode: "A", interval: 0 })
        : Response.json({ token: "chs_x", tokenId: "t1", deviceId: "3" });
    expect(await deviceLogin({ url: URL_BASE, fetch, sleep: async () => {} })).toEqual({
      token: "chs_x",
      tokenId: "t1",
    });
  });

  test("stops when the code expires", async () => {
    const fetch = async (url) =>
      String(url).endsWith("/device")
        ? Response.json({ deviceCode: "dc", userCode: "A", interval: 0 })
        : Response.json({ code: "expired_token", error: "expired" }, { status: 400 });
    await expect(deviceLogin({ url: URL_BASE, fetch, sleep: async () => {} })).rejects.toThrow(
      "expired"
    );
  });
});

describe("access lists", () => {
  test("puts, lists and deletes ciphertext entries per snapshot", async () => {
    const { client } = setup();
    expect(await client.listAccessEntries("snap1")).toEqual([]);
    expect(
      await client.putAccessEntry({ snapshotId: "snap1", recipientId: "alice", ciphertext: "c1" })
    ).toEqual({ snapshotId: "snap1", recipientId: "alice", ciphertext: "c1" });
    await client.putAccessEntry({ snapshotId: "snap1", groupId: "team", ciphertext: "c2" });
    await client.putAccessEntry({ snapshotId: "snap2", recipientId: "bob", ciphertext: "c3" });
    await client.putAccessEntry({ snapshotId: "snap1", recipientId: "alice", ciphertext: "c4" });
    expect(await client.listAccessEntries("snap1")).toEqual([
      { snapshotId: "snap1", recipientId: "alice", ciphertext: "c4" },
      { snapshotId: "snap1", groupId: "team", ciphertext: "c2" },
    ]);
    expect(await client.deleteAccessEntry({ snapshotId: "snap1", recipientId: "alice" })).toBe(
      true
    );
    expect(await client.deleteAccessEntry({ snapshotId: "snap1", recipientId: "alice" })).toBe(
      false
    );
    expect(await client.listAccessEntries("snap1")).toEqual([
      { snapshotId: "snap1", groupId: "team", ciphertext: "c2" },
    ]);
    expect(await client.listAccessEntries("snap2")).toHaveLength(1);
  });

  test("the server stores only the ciphertext", async () => {
    const { server } = setup();
    const response = await server.fetch(
      new Request(`${URL_BASE}/v1/sync/access/snap1/recipients/alice`, {
        method: "PUT",
        headers: { authorization: "Bearer secret" },
        body: JSON.stringify({ ciphertext: "opaque", key: "plaintext-key" }),
      })
    );
    expect(await response.json()).toEqual({
      snapshotId: "snap1",
      recipientId: "alice",
      ciphertext: "opaque",
    });
    expect(JSON.stringify([...server.access.get("snap1").values()])).not.toContain("plaintext");
  });

  test("rejects invalid entries", async () => {
    const { server, client } = setup();
    await expect(
      client.putAccessEntry({
        snapshotId: "snap1",
        recipientId: "a",
        groupId: "g",
        ciphertext: "c",
      })
    ).rejects.toThrow(TypeError);
    await expect(
      client.putAccessEntry({ snapshotId: "snap1", recipientId: "a", ciphertext: "" })
    ).rejects.toThrow(TypeError);
    const response = await server.fetch(
      new Request(`${URL_BASE}/v1/sync/access/snap1/groups/g`, {
        method: "PUT",
        headers: { authorization: "Bearer secret" },
        body: JSON.stringify({ ciphertext: 42 }),
      })
    );
    expect(response.status).toBe(400);
    const unknown = await server.fetch(
      new Request(`${URL_BASE}/v1/sync/access/snap1/users/g`, {
        headers: { authorization: "Bearer secret" },
      })
    );
    expect(unknown.status).toBe(404);
  });

  test("requires the token", async () => {
    const { server } = setup();
    const response = await server.fetch(new Request(`${URL_BASE}/v1/sync/access/snap1`));
    expect(response.status).toBe(401);
  });
});
