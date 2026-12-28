import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createHerdrExtension,
  herdrPane,
  resumeCommand,
  sendToHerdr,
  withoutHerdrPiExtension,
} from "../src/herdr.js";

const reply = (text) => ({
  type: "message",
  message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] },
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const setup = ({ mode = "tui", send, name, ...options } = {}) => {
  const handlers = {};
  const requests = [];
  let blocked;
  const session = { idle: true, entries: [], name, percent: 41.6 };
  createHerdrExtension({
    pane: { paneId: "w1:p1", socketPath: "/herdr.sock" },
    argv: ["--model", "opus"],
    valueFlags: new Set(["--model"]),
    now: () => 1000,
    send:
      send ??
      (async (_path, request) => {
        requests.push(request);
        return true;
      }),
    ...options,
  })({
    on: (event, handler) => (handlers[event] = handler),
    events: { on: (_event, handler) => (blocked = handler) },
    getSessionName: () => session.name,
    getThinkingLevel: () => "high",
  });
  const ctx = {
    mode,
    cwd: "/repo",
    model: { id: "opus" },
    isIdle: () => session.idle,
    getContextUsage: () => ({ percent: session.percent }),
    sessionManager: { getSessionId: () => "s1", getBranch: () => session.entries },
  };
  const emit = async (event, data = {}) => {
    await handlers[event]?.(data, ctx);
    await flush();
  };
  const of = (method) => requests.filter((request) => request.method === method);
  return {
    handlers,
    requests,
    session,
    emit,
    block: async (data) => {
      blocked(data);
      await flush();
    },
    states: () => of("pane.report_agent").map(({ params }) => params.state),
    lastState: () => of("pane.report_agent").at(-1).params,
    metadata: () => of("pane.report_metadata").at(-1).params,
  };
};

describe("herdrPane", () => {
  const env = { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: "/herdr.sock" };

  test("the pane inside herdr, nothing outside", () => {
    expect(herdrPane(env, "darwin")).toEqual({ paneId: "w1:p1", socketPath: "/herdr.sock" });
    expect(herdrPane({}, "darwin")).toBeNull();
    expect(herdrPane({ ...env, HERDR_PANE_ID: undefined }, "darwin")).toBeNull();
  });

  test("a named pipe on Windows", () => {
    expect(herdrPane(env, "win32").socketPath).toBe("\\\\.\\pipe\\/herdr.sock");
  });
});

describe("resumeCommand", () => {
  test("reopens the session with the original options", () => {
    expect(resumeCommand({ argv: ["--no-sync"], sessionId: "s1", cwd: "/repo" })).toEqual([
      "chealt-harness",
      "--no-sync",
      "--session",
      "s1",
      "--cwd",
      "/repo",
      "--resume",
    ]);
  });

  test("nothing when herdr would refuse it", () => {
    expect(resumeCommand({ argv: [], sessionId: "s1", cwd: "/it's" })).toBeUndefined();
    expect(
      resumeCommand({ argv: [], sessionId: "s1", cwd: `/${"a".repeat(9000)}` })
    ).toBeUndefined();
  });
});

describe("createHerdrExtension", () => {
  test("does nothing outside herdr", () => {
    expect(setup({ pane: null }).handlers).toEqual({});
  });

  test("reports idle, working, then idle, with the session", async () => {
    const { emit, states, lastState } = setup();
    await emit("session_start");
    await emit("agent_start");
    await emit("agent_settled");
    expect(states()).toEqual(["idle", "working", "idle"]);
    expect(lastState()).toMatchObject({
      pane_id: "w1:p1",
      source: "chealt-harness",
      agent: "chealt-harness",
      agent_session_id: "s1",
      resume_argv: [
        "chealt-harness",
        "--model",
        "opus",
        "--session",
        "s1",
        "--cwd",
        "/repo",
        "--resume",
      ],
    });
  });

  test("numbers every report higher than the last", async () => {
    const { emit, requests } = setup();
    await emit("session_start");
    await emit("agent_start");
    await emit("session_shutdown", { reason: "quit" });
    const numbers = requests.map(({ params }) => params.seq);
    expect(numbers).toEqual([...new Set(numbers)].sort((a, b) => a - b));
  });

  test("stays working when another run is queued", async () => {
    const { emit, states, session } = setup();
    await emit("session_start");
    await emit("agent_start");
    session.idle = false;
    await emit("agent_settled");
    expect(states()).toEqual(["idle", "working"]);
  });

  test("keeps reporting after a change herdr already has", async () => {
    const { emit, states } = setup();
    await emit("session_start");
    await emit("agent_start");
    await emit("turn_end");
    await emit("agent_settled");
    expect(states()).toEqual(["idle", "working", "idle"]);
  });

  test("a resumed run, which never settles, is idle when it ends", async () => {
    const { emit, states, session } = setup();
    await emit("session_start");
    await emit("agent_start");
    session.idle = false;
    await emit("agent_end");
    expect(states()).toEqual(["idle", "working"]);
    session.idle = true;
    await emit("agent_end");
    expect(states()).toEqual(["idle", "working", "idle"]);
  });

  test("is blocked while a dialog is open", async () => {
    const { emit, states, lastState } = setup();
    await emit("session_start");
    await emit("agent_start");
    await emit("ui_prompt_start", { title: "Delete it?" });
    expect(lastState()).toMatchObject({ state: "blocked", message: "Delete it?" });
    await emit("ui_prompt_end");
    expect(states()).toEqual(["idle", "working", "blocked", "working"]);
  });

  test("is blocked when the reply asks the user something, until the next run", async () => {
    const { emit, states, session } = setup();
    await emit("session_start");
    await emit("agent_start");
    session.entries = [reply("Shall I continue?")];
    await emit("agent_settled");
    await emit("agent_start");
    expect(states()).toEqual(["idle", "working", "blocked", "working"]);
  });

  test("is blocked while another extension says so", async () => {
    const { emit, block, states, lastState } = setup();
    await emit("session_start");
    await block({ active: true, label: "Approve" });
    expect(lastState()).toMatchObject({ state: "blocked", message: "Approve" });
    await block({ active: false });
    expect(states()).toEqual(["idle", "blocked", "idle"]);
  });

  test("is working, labelled compacting, during a compaction", async () => {
    const { emit, states, metadata } = setup();
    await emit("session_start");
    await emit("session_before_compact");
    expect(metadata().state_labels).toEqual({ working: "compacting" });
    await emit("session_compact_failed");
    expect(metadata().clear_state_labels).toBe(true);
    expect(states()).toEqual(["idle", "working", "idle"]);
  });

  test("reports the session name, model, thinking level and context", async () => {
    const { emit, metadata, session } = setup();
    await emit("session_start");
    expect(metadata()).toMatchObject({
      clear_title: true,
      tokens: { model: "opus", thinking: "high", context: "42%" },
    });
    session.name = "Fix the build";
    session.percent = null;
    await emit("session_info_changed");
    expect(metadata()).toMatchObject({ title: "Fix the build", tokens: { context: null } });
  });

  test("clears the pane on quit, but not when the session is replaced", async () => {
    const replaced = setup();
    await replaced.emit("session_start");
    const before = replaced.requests.length;
    await replaced.emit("session_shutdown", { reason: "new" });
    await replaced.emit("agent_settled");
    expect(replaced.requests).toHaveLength(before);

    const { emit, requests } = setup();
    await emit("session_start");
    await emit("session_shutdown", { reason: "quit" });
    expect(requests.slice(-2)).toMatchObject([
      {
        method: "pane.report_metadata",
        params: { clear_title: true, tokens: { model: null, thinking: null, context: null } },
      },
      { method: "pane.release_agent", params: { agent: "chealt-harness" } },
    ]);
  });

  test("reports nothing without the TUI", async () => {
    const { emit, requests } = setup({ mode: "print" });
    await emit("session_start");
    await emit("agent_start");
    await emit("session_shutdown", { reason: "quit" });
    expect(requests).toEqual([]);
  });

  test("sends only the latest state after a slow report", async () => {
    const sent = [];
    let answer;
    const { emit } = setup({
      send: (_path, request) => {
        sent.push(request);
        return new Promise((resolve) => (answer = resolve));
      },
    });
    await emit("session_start");
    await emit("agent_start");
    await emit("ui_prompt_start", { title: "Sure?" });
    while (answer !== undefined) {
      const resolve = answer;
      answer = undefined;
      resolve(true);
      await flush();
    }
    const states = sent.filter(({ method }) => method === "pane.report_agent");
    expect(states.map(({ params }) => params.state)).toEqual(["idle", "blocked"]);
  });
});

describe("sendToHerdr", () => {
  const cleanups = [];
  afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

  test("writes the request as a line, and says whether herdr answered", async () => {
    const directory = mkdtempSync(join(tmpdir(), "herdr-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "herdr.sock");
    const received = [];
    const server = createServer((socket) =>
      socket.on("data", (data) => {
        received.push(data.toString());
        socket.write("{}\n");
      })
    );
    await new Promise((resolve) => server.listen(path, resolve));
    cleanups.push(() => server.close());
    expect(await sendToHerdr(path, { id: "1" })).toBe(true);
    expect(received).toEqual(['{"id":"1"}\n']);
    expect(await sendToHerdr(join(directory, "missing.sock"), { id: "2" })).toBe(false);
  });
});

test("withoutHerdrPiExtension leaves out only herdr's own pi extension", () => {
  const extensions = [
    { path: "/agent/extensions/herdr-agent-state.ts" },
    { path: "/agent/extensions/mine.ts" },
  ];
  expect(withoutHerdrPiExtension({ extensions, errors: [] })).toEqual({
    extensions: [{ path: "/agent/extensions/mine.ts" }],
    errors: [],
  });
});
