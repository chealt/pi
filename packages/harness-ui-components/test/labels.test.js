import { describe, expect, test } from "vitest";
import { toolSummary } from "../src/labels.js";

describe("labels", () => {
  test("tool summary is the main argument on one line, like the harness log", () => {
    expect(toolSummary({ command: "ls\n  -la" })).toBe("ls -la");
    expect(toolSummary({ path: "a.js", offset: 1 })).toBe("a.js");
    expect(toolSummary({ cmd: "x" })).toBe('{"cmd":"x"}');
    expect(toolSummary({})).toBe("");
    expect(toolSummary(undefined)).toBe("");
    expect(toolSummary({ path: "x".repeat(300) })).toHaveLength(200);
  });
});
