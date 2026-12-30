import { describe, expect, test } from "vitest";
import "./dom.js";
import PromptInput from "../src/components/PromptInput.astro";
import SessionArtifacts from "../src/components/SessionArtifacts.astro";
import SessionUsage from "../src/components/SessionUsage.astro";
import SideLayout from "../src/components/SideLayout.astro";
import ToolsUsed from "../src/components/ToolsUsed.astro";
import SessionList from "../src/components/SessionList.astro";
import Status from "../src/components/Status.astro";
import Transcript from "../src/components/Transcript.astro";
import { SESSION_STATUS } from "../src/labels.js";
import {
  appendMessage,
  artifactsElement,
  connectSession,
  sessionUsageElement,
  toolsUsedElement,
} from "../src/live.js";
import { messagesFromEntries } from "../src/session-view.js";
import { sessionUsage } from "../src/usage.js";
import { render } from "./render.js";

await import("../src/elements/index.js");

/** A client that records calls and hands the test the stream handlers. */
const fakeClient = () => {
  const client = { calls: [], closed: false };
  for (const name of ["prompt", "abort", "updateConfig"]) {
    client[name] = async (...args) => {
      client.calls.push([name, ...args]);
    };
  }
  client.subscribe = (id, handlers, options) => {
    client.subscribed = { id, options };
    client.stream = handlers;
    return {
      close: () => {
        client.closed = true;
      },
    };
  };
  return client;
};

const mountPage = async () => {
  document.body.innerHTML = `<main>${[
    await render(SessionList, { sessions: [{ id: "s", status: "finished" }], selected: "s" }),
    await render(Transcript, {
      messages: [{ role: "user", blocks: [{ type: "text", text: "Hi" }] }],
    }),
    await render(PromptInput),
    `<p data-session-status>${await render(Status, { labels: SESSION_STATUS, status: "interrupted" })}</p>`,
  ].join("")}</main>`;
  return document.querySelector("main");
};

const texts = (root) =>
  [...root.querySelectorAll(".messages .message")].map((item) =>
    item.querySelector(".blocks").textContent.trim()
  );

const entry = (message) => ({ type: "message", message });

describe("connectSession", () => {
  test("sends the elements' events to the API", async () => {
    const root = await mountPage();
    const client = fakeClient();
    const connection = connectSession({ root, client, sessionId: "s", lastEventId: 3 });
    expect(client.subscribed).toEqual({ id: "s", options: { lastEventId: 3 } });
    root.querySelector("textarea").value = "go";
    root.querySelector("[type=submit]").click();
    root.querySelector("pi-prompt-input").emit("pi-config-change", { thinking: "high" });
    root.querySelector("pi-prompt-input").emit("pi-config-change", { tools: ["read"] });
    root.querySelector("pi-prompt-input").emit("pi-config-change", { model: undefined });
    root.querySelector("[data-action=abort]").click();
    expect(client.calls).toEqual([
      ["prompt", "s", "go"],
      ["updateConfig", "s", { thinking: "high" }],
      ["updateConfig", "s", { tools: { allow: ["read"] } }],
      ["abort", "s"],
    ]);
    connection.close();
    expect(client.closed).toBe(true);
  });

  test("shows the session waiting when a run ends with a question, and running again on answer", async () => {
    const root = await mountPage();
    const client = fakeClient();
    const statuses = [];
    connectSession({
      root,
      client,
      sessionId: "s",
      lastEventId: 0,
      initialStatus: "interrupted",
      waitsForUser: (given) => given.message.content[0].text.endsWith("?"),
      onStatus: ({ status }) => statuses.push(status),
    });
    const label = () => root.querySelector("pi-session-list .status-label").dataset.status;
    const pageLabel = () => root.querySelector("[data-session-status] .status-label");
    const { stream } = client;
    stream.onStatus({ running: false });
    expect(pageLabel().dataset.status).toBe("interrupted");
    stream.onStatus({ running: true });
    stream.onStatus({ running: false });
    stream.onEntry(
      entry({
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "Shall I go on?" }],
      })
    );
    expect(label()).toBe("waiting");
    expect(pageLabel().dataset.status).toBe("waiting");
    expect(pageLabel().querySelector(":not([hidden])").textContent.trim()).toBe("Waiting for you");
    stream.onEntry(entry({ role: "user", content: [{ type: "text", text: "Yes" }] }));
    stream.onStatus({ running: true });
    expect(label()).toBe("running");
    stream.onEntry(
      entry({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] })
    );
    stream.onStatus({ running: false });
    expect(label()).toBe("finished");
    expect(statuses).toEqual([
      "interrupted",
      "running",
      "finished",
      "waiting",
      "finished",
      "running",
      "finished",
    ]);
  });

  test("follows the session that replaced this one", async () => {
    const root = await mountPage();
    const client = fakeClient();
    const next = [];
    connectSession({ root, client, sessionId: "s", onNextSession: (id) => next.push(id) });
    const link = (sessionId) => ({
      type: "custom",
      customType: "harness-next-session",
      data: { sessionId },
    });
    client.stream.onEntry(link("s"), 4);
    client.stream.onEntry({ type: "custom", customType: "other", data: { sessionId: "x" } }, 5);
    client.stream.onEntry(link("t"), 6);
    expect(next).toEqual(["t"]);
    expect(texts(root).length).toBe(1);
  });

  test("ends the wait when the question is dismissed, until a later question", async () => {
    const root = await mountPage();
    const client = fakeClient();
    connectSession({
      root,
      client,
      sessionId: "s",
      initialStatus: "waiting",
      waitsForUser: (given) => given.message?.content?.[0]?.text?.endsWith("?") === true,
    });
    const pageLabel = () => root.querySelector("[data-session-status] .status-label");
    client.stream.onEntry(
      { type: "custom", customType: "harness-question-dismissed", data: {} },
      4
    );
    expect(pageLabel().dataset.status).toBe("finished");
    client.stream.onEntry(
      entry({
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "Shall I go on?" }],
      }),
      5
    );
    expect(pageLabel().dataset.status).toBe("waiting");
  });

  test("streams a run into the transcript without duplicating its entries", async () => {
    const root = await mountPage();
    const client = fakeClient();
    connectSession({ root, client, sessionId: "s" });
    const { stream } = client;

    stream.onStatus({ running: true });
    expect(root.querySelector("pi-prompt-input").running).toBe(true);
    expect(root.querySelector(".status-label > :not([hidden])").textContent).toBe("Running");
    stream.onEntry(entry({ role: "user", content: "Read a" }), 2);
    stream.onAgent({ type: "message_start", message: { role: "assistant" } });
    stream.onAgent({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "On it" },
    });
    stream.onAgent({
      type: "message_update",
      assistantMessageEvent: {
        type: "toolcall_end",
        toolCall: { id: "t1", name: "read", arguments: { path: "a" } },
      },
    });
    stream.onEntry(entry({ role: "assistant", content: [{ type: "text", text: "On it" }] }), 3);
    stream.onAgent({
      type: "tool_execution_end",
      toolCallId: "t1",
      isError: false,
      result: { content: [{ type: "text", text: "file a" }] },
    });
    stream.onEntry(
      entry({ role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "file a" }] }),
      4
    );
    // A missed reply, replayed from the store after a reconnect.
    stream.onEntry(entry({ role: "assistant", content: [{ type: "text", text: "Done" }] }), 5);
    stream.onStatus({ running: false });

    expect(texts(root).length).toBe(4);
    expect(texts(root)[2]).toContain("On it");
    expect(texts(root)[3]).toBe("Done");
    const call = root.querySelector("pi-tool-call");
    expect(call.dataset.status).toBe("done");
    expect(call.id).toBe("tool-t1");
    expect(call.querySelector(".output").textContent).toBe("file a");
    expect(root.querySelector("pi-prompt-input").running).toBe(false);
    expect(root.querySelector("[aria-busy]")).toBeNull();
  });

  test("times calls replayed from entries by the entries' timestamps", async () => {
    const root = await mountPage();
    const client = fakeClient();
    connectSession({ root, client, sessionId: "s" });
    const { stream } = client;
    stream.onEntry(
      {
        type: "message",
        timestamp: "1970-01-01T00:00:01.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "t1", name: "read", arguments: { path: "a" } }],
        },
      },
      2
    );
    stream.onEntry(
      {
        type: "message",
        timestamp: "1970-01-01T00:00:04.000Z",
        message: {
          role: "toolResult",
          toolCallId: "t1",
          content: [{ type: "text", text: "file a" }],
        },
      },
      3
    );
    const call = root.querySelector("pi-tool-call");
    expect(call.dataset.startedAt).toBe("1000");
    expect(call.dataset.endedAt).toBe("4000");
  });

  test("skips a streamed message's entry when the next one already streams", async () => {
    const root = await mountPage();
    const client = fakeClient();
    connectSession({ root, client, sessionId: "s" });
    const { stream } = client;
    const reply = (text) => {
      stream.onAgent({ type: "message_start", message: { role: "assistant" } });
      stream.onAgent({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: text },
      });
      stream.onAgent({ type: "message_end", message: { role: "assistant" } });
    };
    reply("First");
    reply("Second");
    // Both entries come after both messages streamed (a sync server's push).
    stream.onEntry(entry({ role: "assistant", content: [{ type: "text", text: "First" }] }), 2);
    stream.onEntry(entry({ role: "assistant", content: [{ type: "text", text: "Second" }] }), 3);
    expect(texts(root)).toEqual(["Hi", "First", "Second"]);
  });

  test("decrypts entries and agent events in the order they came", async () => {
    const root = await mountPage();
    const client = fakeClient();
    const opened = [];
    let release;
    const firstEntry = new Promise((resolve) => {
      release = resolve;
    });
    let started;
    const firstStarted = new Promise((resolve) => {
      started = resolve;
    });
    const decrypt = {
      // The first entry takes longest: order must still hold.
      entry: async (sealed, sequence) => {
        if (sequence === 1) {
          started();
          await firstEntry;
        }
        opened.push(sequence);
        return sealed.plain;
      },
      agent: async (sealed) => sealed.plain,
    };
    const errors = [];
    let nextSession;
    const queueDrained = new Promise((resolve) => {
      nextSession = resolve;
    });
    connectSession({
      root,
      client,
      sessionId: "s",
      decrypt,
      onError: (error) => errors.push(error.message),
      onNextSession: (id) => {
        if (id === "done") {
          nextSession();
        }
      },
    });
    const { stream } = client;
    stream.onEntry({ type: "message", plain: entry({ role: "user", content: "Two" }) }, 1);
    stream.onAgent({
      type: "encrypted",
      plain: { type: "message_start", message: { role: "assistant" } },
    });
    stream.onAgent({
      type: "encrypted",
      plain: {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "Three" },
      },
    });
    // One that doesn't open is reported and skipped.
    stream.onAgent({
      type: "encrypted",
      get plain() {
        throw new Error("bad key");
      },
    });
    // Queued after the rest, so its callback waits for them to finish.
    stream.onEntry(
      {
        type: "custom",
        plain: { type: "custom", customType: "harness-next-session", data: { sessionId: "done" } },
      },
      2
    );
    // Let the first entry wait while the later decryptions finish.
    await firstStarted;
    release();
    await queueDrained;
    expect(texts(root)).toEqual(["Hi", "Two", "Three"]);
    expect(errors).toEqual(["bad key"]);
  });

  test("renders entries live the same way as on the server", async () => {
    const entries = [
      entry({ role: "user", content: "Hi" }),
      entry({
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Hmm" },
          { type: "toolCall", id: "t1", name: "bash", arguments: { command: "ls" } },
          { type: "toolCall", id: "t2", name: "read", arguments: { path: "a" } },
          { type: "toolCall", id: "t3", name: "ls", arguments: null },
          { type: "text", text: "Done" },
        ],
      }),
      entry({ role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "a\nb" }] }),
      entry({
        role: "toolResult",
        toolCallId: "t2",
        isError: true,
        content: [{ type: "text", text: "missing" }],
      }),
      entry({ role: "toolResult", toolCallId: "t3", content: [] }),
      {
        type: "custom",
        customType: "session_artifact_events",
        data: {
          events: [
            { kind: "branch", action: "pushed", ref: "main", toolCallId: "t1" },
            {
              kind: "pr",
              action: "created",
              ref: "o/r#5",
              url: "https://github.com/o/r/pull/5",
              toolCallId: "t1",
            },
          ],
        },
      },
    ];
    const messages = messagesFromEntries(entries);
    document.body.innerHTML = await render(Transcript, { messages });
    const server = document.querySelector(".messages").innerHTML;

    document.body.innerHTML = await render(Transcript, {});
    const transcript = document.querySelector("pi-transcript");
    for (const message of messages) {
      appendMessage(transcript, message);
    }
    const normalize = (html) => html.replace(/\s+(?=<)|(?<=>)\s+/g, "").replace(/ open=""/g, "");
    expect(normalize(document.querySelector(".messages").innerHTML)).toBe(normalize(server));
    expect(server).toContain("PR #5 created");
  });

  test("tags a tool call with the artifact events streamed after it", async () => {
    const root = await mountPage();
    const client = fakeClient();
    connectSession({ root, client, sessionId: "s" });
    const { stream } = client;
    stream.onEntry(
      entry({
        role: "assistant",
        content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "git push" } }],
      }),
      2
    );
    const call = root.querySelector("pi-tool-call");
    expect(call.querySelector(".events").hidden).toBe(true);
    const events = {
      type: "custom",
      customType: "session_artifact_events",
      data: {
        events: [
          { kind: "branch", action: "force-pushed", ref: "agent/x", toolCallId: "t1" },
          { kind: "pr", action: "merged", ref: "o/r#5", toolCallId: "elsewhere" },
        ],
      },
    };
    stream.onEntry(events, 3);
    // A replayed entry doesn't tag it twice.
    stream.onEntry(events, 3);
    const tags = [...call.querySelectorAll(".events > li")].map((item) => item.textContent);
    expect(tags).toEqual(["force-pushed agent/x"]);
    expect(call.querySelector(".events").hidden).toBe(false);
  });

  test("artifactsElement renders artifacts as SessionArtifacts does", async () => {
    const artifacts = {
      commits: ["0123456789abcdef"],
      issues: [
        {
          type: "issue",
          ref: "chealt/pi#7",
          url: "https://github.com/chealt/pi/issues/7",
        },
      ],
      prs: ["#9", "draft"],
    };
    const repo = "chealt/pi";
    const events = [
      {
        kind: "issue",
        action: "created",
        ref: "chealt/pi#7",
        url: "https://github.com/chealt/pi/issues/7",
        toolCallId: "call_1",
      },
      {
        kind: "issue",
        action: "commented",
        ref: "chealt/pi#7",
        url: "https://github.com/chealt/pi/issues/7#issuecomment-1",
        toolCallId: "call_2",
      },
    ];
    const server = await render(SessionArtifacts, { artifacts, repo, events });
    const normalize = (html) => html.replace(/\s+(?=<)|(?<=>)\s+/g, "");
    document.body.innerHTML = server;
    const expected = normalize(document.body.querySelector(".session-artifacts").outerHTML);
    const tools = [...document.body.querySelectorAll('.session-artifacts a[href^="#tool-"]')];
    expect(tools.map((tool) => [tool.getAttribute("href"), tool.textContent])).toEqual([
      ["#tool-call_1", "created"],
      ["#tool-call_2", "commented"],
    ]);
    expect(tools[1].getAttribute("aria-label")).toBe("commented #7 (tool call)");
    expect(normalize(artifactsElement(document, artifacts, { repo, events }).outerHTML)).toBe(
      expected
    );
    expect(artifactsElement(document, { commits: [] })).toBeNull();
  });

  test("toolsUsedElement renders tool calls as ToolsUsed does", async () => {
    const entries = [
      {
        type: "message",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", name: "bash", id: "a" },
            { type: "toolCall", name: "read", id: "b" },
            { type: "toolCall", name: "bash", id: "c" },
          ],
        },
      },
    ];
    const server = await render(ToolsUsed, { entries });
    const normalize = (html) => html.replace(/\s+(?=<)|(?<=>)\s+/g, "");
    document.body.innerHTML = server;
    const expected = normalize(document.body.querySelector(".session-tools").outerHTML);
    expect(normalize(toolsUsedElement(document, undefined, entries).outerHTML)).toBe(expected);
    expect(toolsUsedElement(document, [], entries)).toBeNull();
  });

  test("keeps the tools used card in step as tool calls stream in", async () => {
    const initial = [
      entry({
        role: "assistant",
        content: [{ type: "toolCall", id: "t0", name: "bash", arguments: { command: "ls" } }],
      }),
    ];
    document.body.innerHTML = await render(
      SideLayout,
      { label: "Session information" },
      {
        default: await render(Transcript, { messages: messagesFromEntries(initial) }),
        aside: await render(ToolsUsed, { toolCalls: [{ name: "bash", toolCallId: "t0" }] }),
      }
    );
    const root = document.body;
    const client = fakeClient();
    connectSession({ root, client, sessionId: "s" });
    const { stream } = client;
    const labels = () =>
      [...root.querySelectorAll(".session-tools .group .label")].map((label) => label.textContent);
    const links = () =>
      [...root.querySelectorAll(".session-tools a")].map((link) => link.getAttribute("href"));

    expect(labels()).toEqual(["bash"]);
    stream.onAgent({ type: "message_start", message: { role: "assistant" } });
    stream.onAgent({
      type: "message_update",
      assistantMessageEvent: {
        type: "toolcall_end",
        toolCall: { id: "t1", name: "read", arguments: { path: "a" } },
      },
    });
    expect(labels()).toEqual(["bash", "read"]);
    expect(links()).toEqual(["#tool-t0", "#tool-t1"]);

    // The streamed message's entry doesn't add its call twice.
    stream.onEntry(
      entry({
        role: "assistant",
        content: [{ type: "toolCall", id: "t1", name: "read", arguments: { path: "a" } }],
      }),
      2
    );
    // A missed reply replayed from the store adds its call.
    stream.onEntry(
      entry({
        role: "assistant",
        content: [{ type: "toolCall", id: "t2", name: "bash", arguments: { command: "pwd" } }],
      }),
      3
    );
    expect(labels()).toEqual(["bash", "read"]);
    expect(links()).toEqual(["#tool-t0", "#tool-t2", "#tool-t1"]);
  });

  test("renders a session's usage card as the component does", async () => {
    const usage = { input: 345, output: 456, cacheRead: 12000, cacheWrite: 0, cost: 0.0412 };
    const normalize = (html) => html.replace(/\s+(?=<)|(?<=>)\s+/g, "");
    document.body.innerHTML = await render(SessionUsage, { usage });
    const expected = normalize(document.body.querySelector(".session-usage").outerHTML);
    expect(normalize(sessionUsageElement(document, usage).outerHTML)).toBe(expected);
    expect(sessionUsageElement(document, undefined)).toBeNull();
    expect((await render(SessionUsage, {})).trim()).toBe("");
  });

  test("counts each message's tokens and cost in its turn and the session as it streams", async () => {
    const piUsage = (input, output, total) => ({
      input,
      output,
      cacheRead: 0,
      cacheWrite: 0,
      cost: { total },
    });
    const initial = [
      entry({ role: "user", content: "Go" }),
      entry({
        role: "assistant",
        content: [{ type: "text", text: "a" }],
        usage: piUsage(1000, 10, 0.01),
      }),
    ];
    document.body.innerHTML = await render(
      SideLayout,
      { label: "Session information" },
      {
        default: await render(Transcript, { messages: messagesFromEntries(initial) }),
        aside: await render(SessionUsage, { usage: sessionUsage(initial) }),
      }
    );
    const root = document.body;
    const client = fakeClient();
    connectSession({ root, client, sessionId: "s" });
    const { stream } = client;
    const lines = () =>
      [...root.querySelectorAll(".messages .message > .usage")].map((line) =>
        line.hidden ? "" : line.textContent.trim()
      );
    const card = () =>
      [...root.querySelectorAll(".session-usage .value")].map((value) => value.textContent);

    expect(lines()).toEqual(["1.0k in · 10 out · $0.01", "1.0k in · 10 out · $0.01"]);
    expect(card()).toEqual(["1,000", "10", "$0.0100"]);

    stream.onAgent({ type: "message_start", message: { role: "assistant" } });
    expect(lines()).toEqual(["1.0k in · 10 out · $0.01", "1.0k in · 10 out · $0.01", ""]);
    stream.onAgent({
      type: "message_end",
      message: { role: "assistant", usage: piUsage(2000, 20, 0.02) },
    });
    expect(lines()).toEqual([
      "3.0k in · 30 out · $0.03",
      "1.0k in · 10 out · $0.01",
      "2.0k in · 20 out · $0.02",
    ]);
    expect(card()).toEqual(["3,000", "30", "$0.0300"]);

    // The streamed message's entry doesn't count again; a new prompt starts a turn.
    stream.onEntry(entry({ role: "assistant", content: [], usage: piUsage(2000, 20, 0.02) }), 3);
    stream.onEntry(entry({ role: "user", content: "More" }), 4);
    stream.onEntry(
      entry({
        role: "assistant",
        content: [{ type: "text", text: "c" }],
        usage: piUsage(500, 5, 0.005),
      }),
      5
    );
    expect(lines().slice(3)).toEqual(["500 in · 5 out · <$0.01", "500 in · 5 out · <$0.01"]);
    expect(card()).toEqual(["3,500", "35", "$0.0350"]);
  });
});
