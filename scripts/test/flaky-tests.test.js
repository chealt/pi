import { describe, expect, test } from "bun:test";
import { flakyOfSummary, flakyTests, render } from "../flaky-tests.mjs";

const A = "a.spec.js:9:3 › shows the page";
const B = "b.spec.js:4:1 › sends the prompt";

const summary = (...tests) => ({
  annotation_level: "notice",
  title: "🎭 Playwright Run Summary",
  message: [
    `  ${tests.length} flaky`,
    ...tests.map((name) => `    [chromium] › ${name} ${"─".repeat(40)}`),
    "  27 passed (42.1s)",
  ].join("\n"),
});
const failure = (name, message) => ({
  annotation_level: "failure",
  title: `[chromium] › ${name}`,
  message,
});

describe("flaky-tests", () => {
  test("reads only the flaky tests of a summary", () => {
    expect(flakyOfSummary(summary(A, B).message)).toEqual([A, B]);
    expect(flakyOfSummary("  1 failed\n    [chromium] › x.spec.js\n  28 passed (1m)")).toEqual([]);
    expect(flakyOfSummary("  29 passed (42.1s)")).toEqual([]);
  });

  test("puts the most frequent first, with its runs and error", () => {
    const tests = flakyTests([
      { url: "run/1", annotations: [summary(A, B), failure(B, "Timed out")] },
      { url: "run/2", annotations: [summary(B)] },
      { url: "run/3", annotations: [] },
    ]);
    expect(tests).toEqual([
      { test: B, runs: ["run/1", "run/2"], error: "Timed out" },
      { test: A, runs: ["run/1"], error: undefined },
    ]);
    expect(render(tests)).toStartWith(`### ${B}\n\nFlaky in 2 run(s):\n\n- run/1\n- run/2`);
  });

  test("renders nothing when no test is flaky", () => {
    expect(render(flakyTests([{ url: "run/1", annotations: [] }]))).toBe("");
  });

  test("uses a fence longer than any backticks in the error", () => {
    const rendered = render([{ test: A, runs: ["run/1"], error: "bad ````text" }]);
    expect(rendered).toContain("`````text\nbad ````text\n`````");
  });
});
