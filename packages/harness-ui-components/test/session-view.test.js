import { describe, expect, test } from "vitest";
import {
  configUpdate,
  messagesFromEntries,
  pickerValues,
  sessionStatus,
  sessionTitle,
} from "../index.js";

const message = (message) => ({ type: "message", message });

describe("session view", () => {
  test("turns entries into transcript messages with tool results folded in", () => {
    const entries = [
      { type: "session", id: "s" },
      message({ role: "user", content: "Fix it" }),
      message({
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Hmm" },
          { type: "toolCall", id: "t1", name: "read", arguments: { path: "a" } },
          { type: "toolCall", id: "t2", name: "bash", arguments: { cmd: "x" } },
        ],
      }),
      message({ role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "ok" }] }),
      message({
        role: "toolResult",
        toolCallId: "t2",
        isError: true,
        content: [{ type: "text", text: "boom" }],
      }),
      message({ role: "assistant", content: [{ type: "text", text: "Done" }] }),
    ];
    expect(messagesFromEntries(entries)).toEqual([
      { role: "user", blocks: [{ type: "text", text: "Fix it" }] },
      {
        role: "assistant",
        blocks: [
          { type: "thinking", text: "Hmm" },
          {
            type: "tool",
            id: "t1",
            name: "read",
            arguments: { path: "a" },
            status: "done",
            result: "ok",
          },
          {
            type: "tool",
            id: "t2",
            name: "bash",
            arguments: { cmd: "x" },
            status: "error",
            error: "boom",
          },
        ],
      },
      { role: "assistant", blocks: [{ type: "text", text: "Done" }] },
    ]);
  });

  test("shows an assistant error", () => {
    const entries = [message({ role: "assistant", content: [], errorMessage: "No credentials" })];
    expect(messagesFromEntries(entries)[0].blocks).toEqual([
      { type: "text", text: "No credentials" },
    ]);
  });

  test("titles a session by its first prompt", () => {
    expect(sessionTitle([message({ role: "user", content: [{ type: "text", text: "Hi" }] })])).toBe(
      "Hi"
    );
    expect(sessionTitle([message({ role: "user", content: "abcdef" })], 4)).toBe("abc…");
    expect(sessionTitle([])).toBeUndefined();
  });

  test("derives the session status", () => {
    expect(sessionStatus({ running: true })).toBe("running");
    expect(sessionStatus({ needsResume: true })).toBe("interrupted");
    expect(sessionStatus({})).toBe("finished");
  });

  test("maps between the harness config and the pickers", () => {
    expect(pickerValues({ model: "a/x", thinking: "low", tools: { allow: ["read"] } })).toEqual({
      model: "a/x",
      thinking: "low",
      tools: ["read"],
    });
    expect(configUpdate({ model: "", thinking: "high", tools: [] })).toEqual({
      thinking: "high",
      tools: { allow: [] },
    });
  });
});
