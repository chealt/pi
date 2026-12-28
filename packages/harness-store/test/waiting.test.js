import { describe, expect, test } from "bun:test";
import { NEXT_SESSION_ENTRY, QUESTION_DISMISSED_ENTRY, waitsForUser } from "../index.js";

const reply = (text, stopReason = "stop") => ({
  type: "message",
  message: { role: "assistant", content: [{ type: "text", text }], stopReason },
});
const user = { type: "message", message: { role: "user", content: "Do it" } };

describe("waitsForUser", () => {
  test.each([
    ["Shall I continue?", true],
    ["Done. Which one should I pick next?\n", true],
    ["**Shall I open the PR?**", true],
    ["Want me to rebase it (or merge)?)", true],
    ['He asked "why?"', true],
    ["Opened PR #42.", false],
    ["Is this right? I went ahead anyway.", false],
    ["", false],
  ])("%j → %p", (text, expected) => {
    expect(waitsForUser([user, reply(text)])).toBe(expected);
  });

  test("only a final reply counts", () => {
    expect(waitsForUser([user, reply("Run the tests?", "toolUse")])).toBe(false);
    expect(waitsForUser([user, reply("Retry?", "error")])).toBe(false);
    expect(waitsForUser([user, reply("Retry?", "aborted")])).toBe(false);
    // The user answered.
    expect(waitsForUser([reply("Shall I?"), user])).toBe(false);
    expect(waitsForUser([])).toBe(false);
  });

  test.each([NEXT_SESSION_ENTRY, QUESTION_DISMISSED_ENTRY])(
    "%s ends the wait until a later question",
    (customType) => {
      const ended = [user, reply("Merge it?"), { type: "custom", customType, data: {} }];
      expect(waitsForUser(ended)).toBe(false);
      expect(waitsForUser([...ended, user, reply("And deploy it?")])).toBe(true);
    }
  );

  test("ignores other entries after the last message, and non-text parts", () => {
    const asked = {
      type: "message",
      message: {
        role: "assistant",
        stopReason: "stop",
        content: [
          { type: "thinking", thinking: "hmm." },
          { type: "text", text: "Merge it?" },
        ],
      },
    };
    expect(waitsForUser([user, asked, { type: "custom", customType: "x", data: {} }])).toBe(true);
  });
});
