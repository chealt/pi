import { describe, expect, test } from "vitest";
import {
  addUsage,
  formatCost,
  formatTokens,
  sessionUsage,
  tokensIn,
  usageDescription,
  usageLabel,
  usageOf,
  usageRows,
} from "../src/usage.js";

const piUsage = (input, output, cacheRead = 0, cacheWrite = 0, total = 0) => ({
  input,
  output,
  cacheRead,
  cacheWrite,
  totalTokens: input + output + cacheRead + cacheWrite,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total },
});

const assistant = (usage) => ({
  type: "message",
  message: { role: "assistant", content: [], usage },
});

describe("usage", () => {
  test("reads a message's tokens and total cost", () => {
    expect(usageOf({ role: "assistant", usage: piUsage(100, 20, 1000, 50, 0.0123) })).toEqual({
      input: 100,
      output: 20,
      cacheRead: 1000,
      cacheWrite: 50,
      cost: 0.0123,
    });
  });

  test("has no usage without any, or with only zeros and junk", () => {
    expect(usageOf({ role: "user", content: "hi" })).toBeUndefined();
    expect(usageOf({ role: "assistant", usage: piUsage(0, 0) })).toBeUndefined();
    expect(
      usageOf({ role: "assistant", usage: { input: "5", output: -1, cost: {} } })
    ).toBeUndefined();
    expect(usageOf({ role: "assistant", usage: null })).toBeUndefined();
  });

  test("adds usages, either of which may be missing", () => {
    const a = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 0.5 };
    expect(addUsage(a, a)).toEqual({ input: 2, output: 4, cacheRead: 6, cacheWrite: 8, cost: 1 });
    expect(addUsage(undefined, a)).toEqual(a);
    expect(addUsage(a, undefined)).toEqual(a);
    expect(addUsage(undefined, undefined)).toBeUndefined();
  });

  test("sums a session's assistant messages", () => {
    const entries = [
      { type: "message", message: { role: "user", content: "go" } },
      assistant(piUsage(10, 5, 100, 0, 0.01)),
      { type: "message", message: { role: "toolResult", toolCallId: "t", content: [] } },
      assistant(piUsage(20, 7, 200, 10, 0.02)),
      assistant(undefined),
    ];
    expect(sessionUsage(entries)).toEqual({
      input: 30,
      output: 12,
      cacheRead: 300,
      cacheWrite: 10,
      cost: 0.03,
    });
    expect(sessionUsage([])).toBeUndefined();
    expect(sessionUsage(undefined)).toBeUndefined();
  });

  test("formats tokens in, out and cost", () => {
    const usage = { input: 345, output: 456, cacheRead: 12000, cacheWrite: 0, cost: 0.0412 };
    expect(tokensIn(usage)).toBe(12345);
    expect([950, 1234, 34_499, 1_500_000].map(formatTokens)).toEqual([
      "950",
      "1.2k",
      "34k",
      "1.5M",
    ]);
    expect([0, 0.004, 1.234].map(formatCost)).toEqual(["$0", "<$0.01", "$1.23"]);
    expect(usageLabel(usage)).toBe("12k in · 456 out · $0.04");
    expect(usageRows(usage)).toEqual([
      { label: "Tokens in", value: "12,345 (12,000 cached)" },
      { label: "Tokens out", value: "456" },
      { label: "Cost", value: "$0.0412" },
    ]);
    expect(usageDescription(usage)).toBe(
      "tokens in 12,345 (12,000 cached), tokens out 456, cost $0.0412"
    );
  });
});
