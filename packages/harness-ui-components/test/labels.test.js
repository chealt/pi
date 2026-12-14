import { describe, expect, test } from "vitest";
import { previewText, toolSummary } from "../src/labels.js";

describe("labels", () => {
  test("tool summary is the main argument on one line, like the harness log", () => {
    expect(toolSummary({ command: "ls\n  -la" })).toBe("ls -la");
    expect(toolSummary({ path: "a.js", offset: 1 })).toBe("a.js");
    expect(toolSummary({ cmd: "x" })).toBe('{"cmd":"x"}');
    expect(toolSummary({})).toBe("");
    expect(toolSummary(undefined)).toBe("");
    expect(toolSummary({ path: "x".repeat(300) })).toHaveLength(200);
  });

  test("preview keeps the first lines and counts the rest", () => {
    expect(previewText("a\nb\n", 2)).toBe("a\nb");
    expect(previewText("a\nb\nc", 2)).toBe("a\nb\n... (1 more line)");
    expect(previewText("a\nb\nc\nd", 2)).toBe("a\nb\n... (2 more lines)");
    expect(previewText({ ok: true }, 1)).toBe("{\n... (2 more lines)");
  });
});
