import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendArtifactEvents, appendArtifacts } from "@chealt/harness-store";
import { MemorySessionStore } from "@chealt/harness-store/interface";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createHarnessHandler } from "../index.js";

const cleanups = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()();
  }
});

const setup = async ({ store = new MemorySessionStore(), token, responses = [] } = {}) => {
  const cwd = mkdtempSync(join(tmpdir(), "harness-server-"));
  const agentDir = join(cwd, ".agent");
  const faux = fauxProvider({ models: [{ id: "plain" }, { id: "thinker", reasoning: true }] });
  faux.setResponses(responses);
  const modelRuntime = await ModelRuntime.create({
    modelsPath: null,
    authPath: join(agentDir, "auth.json"),
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const provider = faux.getModel().provider;
  const create = () => {
    const handler = createHarnessHandler({
      store,
      cwd,
      token,
      onError: (error) => console.error(error),
      configDefaults: { model: `${provider}/plain` },
      harnessOptions: {
        agentDir,
        modelRuntime,
        builtinExtensions: false,
        resourceLoaderOptions: {
          noExtensions: true,
          noSkills: true,
          noPromptTemplates: true,
          noThemes: true,
          noContextFiles: true,
        },
        settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted: false }),
      },
    });
    cleanups.push(() => handler.close());
    return handler;
  };
  cleanups.push(() => rmSync(cwd, { recursive: true, force: true }));
  const handler = create();
  return { cwd, store, faux, provider, handler, create };
};

const request = async (handler, method, path, body, headers = {}) => {
  const response = await handler.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  );
  const text = await response.text();
  return { status: response.status, body: text === "" ? undefined : JSON.parse(text) };
};

const assistantTexts = (entries) =>
  entries
    .filter((entry) => entry.type === "message" && entry.message.role === "assistant")
    .map((entry) =>
      entry.message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("")
    );

/** Read SSE frames from a response until `until(frames)` is true. */
const readEvents = async (response, until) => {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const frames = [];
  let buffer = "";
  while (!until(frames)) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    let split = buffer.indexOf("\n\n");
    while (split !== -1) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const frame = {};
      for (const line of block.split("\n")) {
        const colon = line.indexOf(": ");
        if (colon > 0) {
          frame[line.slice(0, colon)] = line.slice(colon + 2);
        }
      }
      if (frame.event !== undefined) {
        frames.push({ ...frame, data: JSON.parse(frame.data) });
      }
      split = buffer.indexOf("\n\n");
    }
  }
  await reader.cancel();
  return frames;
};

describe("createHarnessHandler", () => {
  test("needs a store and a cwd", () => {
    expect(() => createHarnessHandler({ cwd: "/project" })).toThrow("store");
    expect(() => createHarnessHandler({ store: new MemorySessionStore() })).toThrow("cwd");
  });

  test("creates, prompts and lists sessions", async () => {
    const { handler, provider } = await setup({ responses: [fauxAssistantMessage("hello")] });

    const created = await request(handler, "POST", "/sessions", { thinking: "off" });
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect(created.body.config.model).toBe(`${provider}/plain`);

    const prompted = await request(handler, "POST", `/sessions/${id}/prompt`, { text: "hi" });
    expect(prompted.status).toBe(202);
    await handler.idle(id);

    const session = await request(handler, "GET", `/sessions/${id}`);
    expect(session.body.running).toBe(false);
    expect(assistantTexts(session.body.entries)).toEqual(["hello"]);

    const list = await request(handler, "GET", "/sessions");
    expect(list.body.map((item) => item.id)).toEqual([id]);
    expect(list.body[0].prompt).toBe("hi");
  });

  test("lists what each session produced, as synced metadata carries it", async () => {
    const { handler, store } = await setup();
    const worked = (await request(handler, "POST", "/sessions", {})).body.id;
    const idle = (await request(handler, "POST", "/sessions", {})).body.id;
    const url = "https://github.com/chealt/pi/issues/7";
    appendArtifacts(store, worked, { issues: [url] });
    appendArtifactEvents(store, worked, [
      { kind: "issue", action: "created", ref: "chealt/pi#7", url, toolCallId: "c1" },
    ]);

    const list = (await request(handler, "GET", "/sessions")).body;
    expect(list.find((item) => item.id === worked).metadata).toEqual({
      artifacts: { commits: [], issues: [url], prs: [] },
      artifactEvents: [
        { kind: "issue", action: "created", ref: "chealt/pi#7", url, toolCallId: "c1" },
      ],
    });
    // Nothing produced: no metadata, as before.
    expect(list.find((item) => item.id === idle)).not.toHaveProperty("metadata");
  });

  test("lists a session whose last reply asks its user something as waiting", async () => {
    const { handler } = await setup({ responses: [fauxAssistantMessage("Shall I open the PR?")] });
    const id = (await request(handler, "POST", "/sessions", {})).body.id;
    await request(handler, "POST", `/sessions/${id}/prompt`, { text: "fix it" });
    await handler.idle(id);

    const [item] = (await request(handler, "GET", "/sessions")).body;
    // Its metadata also has the reply's `usage`.
    expect(item.metadata).toMatchObject({ waitingForUser: true });
  });

  test("dismisses a session's question until it asks another", async () => {
    const { handler } = await setup({
      responses: [fauxAssistantMessage("Shall I open the PR?"), fauxAssistantMessage("Merge it?")],
    });
    const id = (await request(handler, "POST", "/sessions", {})).body.id;
    const waiting = async () =>
      (await request(handler, "GET", `/sessions/${id}`)).body.waitingForUser;
    await request(handler, "POST", `/sessions/${id}/prompt`, { text: "fix it" });
    await handler.idle(id);
    expect(await waiting()).toBe(true);

    const dismissed = await request(handler, "POST", `/sessions/${id}/dismiss`);
    expect(dismissed.body).toEqual({ id, waitingForUser: false });
    expect(await waiting()).toBe(false);
    const [item] = (await request(handler, "GET", "/sessions")).body;
    expect(item.metadata).not.toHaveProperty("waitingForUser");

    await request(handler, "POST", `/sessions/${id}/prompt`, { text: "go on" });
    await handler.idle(id);
    expect(await waiting()).toBe(true);
  });

  test("lists each session's token use and cost", async () => {
    const { handler, store } = await setup();
    const id = (await request(handler, "POST", "/sessions", {})).body.id;
    store.append(id, {
      type: "message",
      id: "r1",
      parentId: null,
      timestamp: new Date().toISOString(),
      message: {
        role: "assistant",
        content: [],
        usage: { input: 12, output: 3, cacheRead: 40, cacheWrite: 0, cost: { total: 0.02 } },
      },
    });
    const list = (await request(handler, "GET", "/sessions")).body;
    expect(list.find((item) => item.id === id).metadata).toEqual({
      usage: { input: 12, output: 3, cacheRead: 40, cacheWrite: 0, cost: 0.02 },
    });
  });

  test("creates a session with the id the caller picks", async () => {
    const { handler, store } = await setup();
    const created = await request(handler, "POST", "/sessions", { id: "chosen-1" });
    expect(created.status).toBe(201);
    expect(created.body.id).toBe("chosen-1");
    expect(store.read("chosen-1")[0]).toMatchObject({ type: "session", id: "chosen-1" });
    expect((await request(handler, "POST", "/sessions", { id: "chosen-1" })).status).toBe(409);
    expect((await request(handler, "POST", "/sessions", { id: "../x" })).status).toBe(400);
    expect((await request(handler, "POST", "/sessions", { id: 7 })).status).toBe(400);
    expect((await request(handler, "POST", "/sessions", { id: "events" })).status).toBe(400);
  });

  test("changes the config between turns and rejects bad config", async () => {
    const { handler, provider } = await setup();
    const { body } = await request(handler, "POST", "/sessions", {});

    const changed = await request(handler, "PATCH", `/sessions/${body.id}/config`, {
      model: `${provider}/thinker`,
      thinking: "high",
      tools: { allow: ["read"] },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toEqual({
      model: `${provider}/thinker`,
      thinking: "high",
      tools: { allow: ["read"] },
    });

    const bad = await request(handler, "PATCH", `/sessions/${body.id}/config`, { colour: "red" });
    expect(bad.status).toBe(400);
    expect((await request(handler, "POST", "/sessions", { thinking: "loud" })).status).toBe(400);
    expect((await request(handler, "GET", "/sessions/missing")).status).toBe(404);
  });

  test("lists models and tools", async () => {
    const { handler, provider } = await setup();
    const models = await request(handler, "GET", "/models");
    const thinker = models.body.find((model) => model.id === `${provider}/thinker`);
    expect(thinker).toMatchObject({ provider, model: "thinker", reasoning: true });
    const tools = await request(handler, "GET", "/tools");
    expect(tools.body.map((tool) => tool.name)).toContain("read");
  });

  test("requires the token when one is set", async () => {
    const { handler } = await setup({ token: "secret" });
    expect((await request(handler, "GET", "/sessions")).status).toBe(401);
    const allowed = await request(handler, "GET", "/sessions", undefined, {
      authorization: "Bearer secret",
    });
    expect(allowed.status).toBe(200);
    expect((await request(handler, "GET", "/sessions?token=secret")).status).toBe(200);
  });

  test("streams agent events and replays entries after Last-Event-ID", async () => {
    const { handler } = await setup({ responses: [fauxAssistantMessage("streamed")] });
    const { body } = await request(handler, "POST", "/sessions", {});
    const id = body.id;

    const live = await handler.fetch(new Request(`http://localhost/sessions/${id}/events`));
    expect(live.headers.get("content-type")).toStartWith("text/event-stream");
    await request(handler, "POST", `/sessions/${id}/prompt`, { text: "hi" });
    const frames = await readEvents(live, (seen) =>
      seen.some(
        (frame) =>
          frame.event === "status" &&
          frame.data.running === false &&
          seen.some((f) => f.event === "agent" && f.data.type === "agent_end")
      )
    );
    expect(
      frames.some((frame) => frame.event === "agent" && frame.data.type === "message_update")
    ).toBe(true);
    const entryFrames = frames.filter((frame) => frame.event === "entry");
    expect(entryFrames.map((frame) => Number(frame.id))).toEqual(
      entryFrames.map((_, index) => index)
    );

    // A reconnecting client gets only what came after its last id.
    const total = (await request(handler, "GET", `/sessions/${id}`)).body.entries.length;
    const lastSeen = total - 3;
    const replay = await handler.fetch(
      new Request(`http://localhost/sessions/${id}/events`, {
        headers: { "last-event-id": String(lastSeen) },
      })
    );
    const replayed = await readEvents(replay, (seen) =>
      seen.some((frame) => frame.event === "status")
    );
    expect(
      replayed.filter((frame) => frame.event === "entry").map((frame) => Number(frame.id))
    ).toEqual([total - 2, total - 1]);
  });

  test("streams session list changes", async () => {
    const { handler } = await setup({ responses: [fauxAssistantMessage("hello")] });
    const live = await handler.fetch(new Request("http://localhost/sessions/events"));
    expect(live.status).toBe(200);
    expect(live.headers.get("content-type")).toStartWith("text/event-stream");

    const { body } = await request(handler, "POST", "/sessions", {});
    const id = body.id;
    await request(handler, "POST", `/sessions/${id}/prompt`, { text: "hi" });
    const frames = await readEvents(live, (seen) =>
      seen.some((frame) => frame.data.running === false && frame.data.prompt === "hi")
    );
    expect(frames.every((frame) => frame.event === "session" && frame.data.id === id)).toBe(true);
    expect(frames[0].data).toMatchObject({ id, running: false });
    expect(frames[0].data.prompt).toBeUndefined();
    expect(frames.some((frame) => frame.data.running === true)).toBe(true);
    // Unchanged items aren't sent twice.
    const items = frames.map((frame) => JSON.stringify(frame.data));
    expect(items.every((item, index) => index === 0 || item !== items[index - 1])).toBe(true);

    await handler.idle(id);
    const list = await request(handler, "GET", "/sessions");
    expect(frames.at(-1).data).toEqual(list.body[0]);
    expect((await request(handler, "POST", "/sessions/events")).status).toBe(405);
  });

  test("keeps sessions across restarts and resumes an interrupted run", async () => {
    const store = new MemorySessionStore();
    const { handler, create, provider } = await setup({
      store,
      responses: [fauxAssistantMessage("done")],
    });
    const { body } = await request(handler, "POST", "/sessions", {});
    const id = body.id;
    // Simulate a crash in the middle of a tool call.
    const [header] = store.read(id);
    let parentId = store.read(id).at(-1).id;
    const append = (message) => {
      const entry = {
        type: "message",
        id: crypto.randomUUID().slice(0, 8),
        parentId,
        timestamp: new Date().toISOString(),
        message,
      };
      parentId = entry.id;
      store.append(id, entry);
    };
    append({ role: "user", content: [{ type: "text", text: "read it" }], timestamp: Date.now() });
    append({
      ...fauxAssistantMessage(fauxToolCall("read", { path: "README.md" }), {
        stopReason: "toolUse",
      }),
      provider,
      model: "plain",
    });
    expect(header.type).toBe("session");
    await handler.close();

    const restarted = create();
    const session = await request(restarted, "GET", `/sessions/${id}`);
    expect(session.status).toBe(200);
    expect(session.body.needsResume).toBe(true);
    expect((await request(restarted, "POST", `/sessions/${id}/resume`)).status).toBe(202);
    await restarted.idle(id);

    const resumed = await request(restarted, "GET", `/sessions/${id}`);
    expect(resumed.body.needsResume).toBe(false);
    expect(assistantTexts(resumed.body.entries).at(-1)).toBe("done");
  });
});
