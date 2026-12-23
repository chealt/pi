import { describe, expect, test } from "bun:test";
import { usageFromEntries } from "../index.js";
import { usageFromEntries as fromInterface } from "../src/session-store.js";

const reply = (usage) => ({ type: "message", message: { role: "assistant", content: [], usage } });

describe("usageFromEntries", () => {
  test("sums the token use and cost of every assistant message", () => {
    const entries = [
      { type: "session", id: "s" },
      { type: "message", message: { role: "user", content: "go", usage: { input: 99 } } },
      reply({ input: 10, output: 5, cacheRead: 100, cacheWrite: 1, cost: { total: 0.25 } }),
      reply({ input: 20, output: 7, cacheRead: 0, cacheWrite: 0, cost: { total: 0.5 } }),
      reply(undefined),
      reply({ input: "x", output: -3, cost: null }),
    ];
    expect(usageFromEntries(entries)).toEqual({
      input: 30,
      output: 12,
      cacheRead: 100,
      cacheWrite: 1,
      cost: 0.75,
    });
    expect(fromInterface(entries)).toEqual(usageFromEntries(entries));
  });

  test("is undefined when no reply used anything", () => {
    expect(usageFromEntries([])).toBeUndefined();
    expect(usageFromEntries(undefined)).toBeUndefined();
    expect(usageFromEntries([reply({ input: 0, output: 0, cost: { total: 0 } })])).toBeUndefined();
  });
});
