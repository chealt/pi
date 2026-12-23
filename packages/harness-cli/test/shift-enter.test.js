import { describe, expect, test } from "bun:test";
import { ProcessTerminal } from "@earendil-works/pi-tui";
import { ShiftEnterTerminal, normalizeShiftEnter } from "../src/shift-enter.js";

describe("normalizeShiftEnter", () => {
  test("turns an Enter without Shift into Shift+Enter when Shift is held", () => {
    for (const key of ["\r", "\u001B\r", "\u001B[13u", "\u001B[13;3u", "\u001B[27;3;13~"]) {
      expect(normalizeShiftEnter(key, true, false)).toBe("\u001B[13;2u");
    }
  });

  test("leaves Enter alone without Shift or with Option held", () => {
    expect(normalizeShiftEnter("\r", false, false)).toBe("\r");
    expect(normalizeShiftEnter("\r", true, true)).toBe("\r");
    expect(normalizeShiftEnter("\u001B[13;3u", true, true)).toBe("\u001B[13;3u");
  });

  test("leaves an explicit Shift+Enter and other keys alone", () => {
    expect(normalizeShiftEnter("\u001B[13;2u", true, false)).toBe("\u001B[13;2u");
    expect(normalizeShiftEnter("a", true, false)).toBe("a");
  });

  test("wires the local modifier fallback into the terminal input handler on macOS", () => {
    const original = ProcessTerminal.prototype.start;
    let handler;
    ProcessTerminal.prototype.start = function (onInput) {
      handler = onInput;
    };
    try {
      const received = [];
      const terminal = new ShiftEnterTerminal({
        platform: "darwin",
        modifier: { isModifierPressed: (key) => key === "shift" },
      });
      terminal.start(
        (data) => received.push(data),
        () => {}
      );
      handler("\r");
      handler("\u001B[13;2u");
      expect(received).toEqual(["\u001B[13;2u", "\u001B[13;2u"]);
    } finally {
      ProcessTerminal.prototype.start = original;
    }
  });

  test("passes input through unchanged outside macOS", () => {
    const original = ProcessTerminal.prototype.start;
    let handler;
    ProcessTerminal.prototype.start = function (onInput) {
      handler = onInput;
    };
    try {
      const received = [];
      const terminal = new ShiftEnterTerminal({
        platform: "linux",
        modifier: { isModifierPressed: () => true },
      });
      terminal.start(
        (data) => received.push(data),
        () => {}
      );
      handler("\r");
      expect(received).toEqual(["\r"]);
    } finally {
      ProcessTerminal.prototype.start = original;
    }
  });
});
