import { afterEach, describe, expect, jest, test } from "bun:test";
import { agentEventForSync, createAgentEventStreamer } from "../src/agent-events.js";
import { createSyncClient } from "../src/client.js";
import { createMemorySyncServer } from "../src/memory-server.js";

const SESSION = "0198f3c2-aaaa-7bbb-8ccc-000000000002";

const delta = (text) => ({
  type: "message_update",
  message: { role: "assistant", content: [{ type: "text", text: `everything so far ${text}` }] },
  assistantMessageEvent: { type: "text_delta", delta: text, partial: { big: true } },
});

describe("agentEventForSync", () => {
  test("keeps what the UI renders, without the message so far", () => {
    expect(agentEventForSync(delta("hi"))).toEqual({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "hi" },
    });
    expect(
      agentEventForSync({ type: "message_start", message: { role: "assistant", content: [] } })
    ).toEqual({ type: "message_start", message: { role: "assistant" } });
    expect(
      agentEventForSync({
        type: "tool_execution_end",
        toolCallId: "t1",
        toolName: "ls",
        isError: false,
        result: { content: [{ type: "text", text: "a" }] },
      })
    ).toEqual({
      type: "tool_execution_end",
      toolCallId: "t1",
      isError: false,
      result: { content: [{ type: "text", text: "a" }] },
    });
  });

  test("drops events the UI doesn't render", () => {
    expect(agentEventForSync({ type: "turn_start" })).toBeUndefined();
    expect(
      agentEventForSync({ type: "message_update", assistantMessageEvent: { type: "text_start" } })
    ).toBeUndefined();
  });
});

afterEach(() => {
  jest.useRealTimers();
});

describe("createAgentEventStreamer", () => {
  test("batches events, one send at a time, in order", async () => {
    jest.useFakeTimers();
    const batches = [];
    let release;
    const streamer = createAgentEventStreamer({
      intervalMs: 1,
      send: async (events) => {
        batches.push(events.map((event) => event.assistantMessageEvent.delta));
        if (batches.length === 1) {
          await new Promise((resolve) => {
            release = resolve;
          });
        }
      },
    });
    streamer.add(delta("a"));
    streamer.add(delta("b"));
    await jest.advanceTimersByTimeAsync(5);
    streamer.add(delta("c"));
    streamer.add(delta("d"));
    await jest.advanceTimersByTimeAsync(5);
    expect(batches).toEqual([["a", "b"]]);
    release();
    await streamer.flush();
    expect(batches).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  test("drops events past maxQueue, and a batch that fails", async () => {
    const errors = [];
    const sent = [];
    const streamer = createAgentEventStreamer({
      intervalMs: 1000,
      maxQueue: 2,
      send: async (events) => {
        sent.push(events.length);
        throw new Error("down");
      },
      onError: (error) => errors.push(error.message),
    });
    streamer.add(delta("a"));
    streamer.add(delta("b"));
    streamer.add(delta("c"));
    await streamer.flush();
    expect(sent).toEqual([2]);
    expect(errors).toEqual(["down"]);
    await streamer.flush();
    expect(sent).toEqual([2]);
  });
});

describe("pushAgentEvents", () => {
  test("posts the events to the session's agent-events", async () => {
    const server = createMemorySyncServer({ token: "secret" });
    const client = createSyncClient({
      url: "https://sync.test",
      token: "secret",
      fetch: (url, init) => server.fetch(new Request(url, init)),
    });
    const events = [{ type: "agent_end" }];
    expect(await client.pushAgentEvents(SESSION, events)).toBe(1);
    expect(server.agentEvents.get(SESSION)).toEqual(events);
  });
});
