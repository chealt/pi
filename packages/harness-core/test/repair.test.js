import { describe, expect, test } from "bun:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  INTERRUPTED_TOOL_RESULT,
  interruptedToolCalls,
  needsResume,
  repairInterruptedToolCalls,
} from "../src/repair.js";

const cwd = "/tmp/harness-project";

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const userMessage = (text) => ({
  role: "user",
  content: [{ type: "text", text }],
  timestamp: Date.now(),
});

const assistantMessage = (content, stopReason = "toolUse") => ({
  role: "assistant",
  content,
  api: "anthropic-messages",
  provider: "faux",
  model: "faux-1",
  usage,
  stopReason,
  timestamp: Date.now(),
});

const toolResultMessage = (toolCallId, toolName, text, isError = false) => ({
  role: "toolResult",
  toolCallId,
  toolName,
  content: [{ type: "text", text }],
  isError,
  timestamp: Date.now(),
});

const toolCall = (id, name) => ({
  type: "toolCall",
  id,
  name,
  arguments: {},
});

describe("interruptedToolCalls", () => {
  test("finds a call with no result", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(userMessage("read it"));
    manager.appendMessage(assistantMessage([toolCall("call-1", "read")]));

    expect(interruptedToolCalls(manager)).toEqual([
      expect.objectContaining({ toolCallId: "call-1", toolName: "read" }),
    ]);
  });

  test("leaves answered calls alone", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(userMessage("read it"));
    manager.appendMessage(assistantMessage([toolCall("call-1", "read")]));
    manager.appendMessage(toolResultMessage("call-1", "read", "contents"));

    expect(interruptedToolCalls(manager)).toEqual([]);
  });

  test("finds every unanswered call in one message", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(userMessage("read both"));
    manager.appendMessage(
      assistantMessage([toolCall("call-1", "read"), toolCall("call-2", "write")])
    );
    manager.appendMessage(toolResultMessage("call-1", "read", "contents"));

    expect(interruptedToolCalls(manager).map((call) => call.toolCallId)).toEqual(["call-2"]);
  });

  test.each(["error", "aborted"])("ignores the calls of a reply that ended with %s", (reason) => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(userMessage("read it"));
    manager.appendMessage(assistantMessage([toolCall("call-1", "read")], reason));

    expect(interruptedToolCalls(manager)).toEqual([]);
  });

  test("ignores a call the conversation has moved on from", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(userMessage("read it"));
    manager.appendMessage(assistantMessage([toolCall("call-1", "read")]));
    manager.appendMessage(userMessage("never mind"));

    expect(interruptedToolCalls(manager)).toEqual([]);
  });
});

describe("repairInterruptedToolCalls", () => {
  test("appends an error result for the interrupted call", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(userMessage("read it"));
    manager.appendMessage(assistantMessage([toolCall("call-1", "read")]));

    const repaired = repairInterruptedToolCalls(manager);

    expect(repaired).toHaveLength(1);
    const last = manager.getBranch().at(-1);
    expect(last.type).toBe("message");
    expect(last.message.role).toBe("toolResult");
    expect(last.message.toolCallId).toBe("call-1");
    expect(last.message.isError).toBe(true);
    expect(last.message.content[0].text).toBe(INTERRUPTED_TOOL_RESULT);
  });

  test("does nothing when every call has a result", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(userMessage("read it"));
    manager.appendMessage(assistantMessage([toolCall("call-1", "read")]));
    manager.appendMessage(toolResultMessage("call-1", "read", "contents"));

    expect(repairInterruptedToolCalls(manager)).toEqual([]);
    expect(manager.getBranch()).toHaveLength(3);
  });

  test("hides results an earlier version added for a failed reply, once", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(userMessage("read it"));
    manager.appendMessage(assistantMessage([toolCall("call-1", "read")], "error"));
    manager.appendMessage(assistantMessage([{ type: "text", text: "done" }], "stop"));
    manager.appendMessage(toolResultMessage("call-1", "read", INTERRUPTED_TOOL_RESULT, true));

    expect(repairInterruptedToolCalls(manager)).toEqual([]);

    const { messages } = manager.buildSessionContext();
    expect(messages.filter((message) => message.role === "toolResult")).toEqual([]);
    const { length } = manager.getBranch();
    repairInterruptedToolCalls(manager);
    expect(manager.getBranch()).toHaveLength(length);
  });
});

describe("needsResume", () => {
  test("is true when the model still owes an answer to a user", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(userMessage("hello"));

    expect(needsResume(manager)).toBe(true);
  });

  test("is true after a tool result", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(userMessage("read it"));
    manager.appendMessage(assistantMessage([toolCall("call-1", "read")]));
    manager.appendMessage(toolResultMessage("call-1", "read", "contents"));

    expect(needsResume(manager)).toBe(true);
  });

  test("is false after a final assistant answer", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(userMessage("hello"));
    manager.appendMessage(assistantMessage([{ type: "text", text: "hi" }], "stop"));

    expect(needsResume(manager)).toBe(false);
  });
});
