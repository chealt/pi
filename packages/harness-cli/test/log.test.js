import { describe, expect, test } from "bun:test";
import {
  createHarnessLogger,
  formatDuration,
  summarizeArguments,
  summarizeError,
  truncate,
} from "../src/log.js";

const createLogger = (options = {}) => {
  const output = [];
  const errors = [];
  const logger = createHarnessLogger({
    write: (text) => output.push(text),
    writeError: (text) => errors.push(text),
    ...options,
  });
  return { errors, output, logger };
};

const textDelta = (delta) => ({
  type: "message_update",
  assistantMessageEvent: { type: "text_delta", delta },
});

describe("harness log summaries", () => {
  test("summarizes a bash command on one line", () => {
    expect(summarizeArguments({ command: "bun  test\n --watch" })).toBe("bun test --watch");
  });

  test("summarizes a file path", () => {
    expect(summarizeArguments({ path: "packages/harness/src/harness.js" })).toBe(
      "packages/harness/src/harness.js"
    );
  });

  test("truncates a long summary", () => {
    const summary = summarizeArguments({ command: "x".repeat(500) });
    expect(summary).toHaveLength(203);
    expect(summary.endsWith("...")).toBe(true);
  });

  test("extracts the text of an error result", () => {
    expect(summarizeError({ content: [{ type: "text", text: "boom\nagain" }] })).toBe("boom again");
    expect(summarizeError({})).toBe("");
  });

  test("formats a duration when the event has one", () => {
    expect(formatDuration(1234)).toBe(" (1.2s)");
    expect(formatDuration(undefined)).toBe("");
  });

  test("truncate leaves short text alone", () => {
    expect(truncate("short", 10)).toBe("short");
  });
});

describe("createHarnessLogger", () => {
  test("streams assistant text and separates tool lines", () => {
    const { errors, output, logger } = createLogger();
    logger.event(textDelta("I will run the tests."));
    logger.event({ type: "tool_execution_start", toolName: "bash", args: { command: "bun test" } });
    logger.event({
      type: "tool_execution_end",
      toolName: "bash",
      isError: false,
      durationMs: 1200,
    });
    logger.end();

    expect(output.join("")).toBe(
      [
        "[harness] assistant> I will run the tests.",
        "[harness] tool bash: bun test",
        "[harness] tool bash done (1.2s)",
        "",
      ].join("\n")
    );
    expect(errors.join("")).toBe("");
  });

  test("logs a failed tool call to stderr with the error text", () => {
    const { errors, output, logger } = createLogger();
    logger.event({
      type: "tool_execution_end",
      toolName: "bash",
      isError: true,
      result: { content: [{ type: "text", text: "exit code 1" }] },
    });

    expect(output.join("")).toBe("");
    expect(errors.join("")).toContain("[harness] error: tool bash failed: exit code 1");
  });

  test("logs retries, compaction and aborts to the right stream", () => {
    const { errors, output, logger } = createLogger();
    logger.event({
      type: "auto_retry_start",
      attempt: 1,
      maxAttempts: 3,
      errorMessage: "rate limited",
    });
    logger.event({ type: "auto_retry_end", success: true, attempt: 1 });
    logger.event({ type: "compaction_start", reason: "threshold" });
    logger.event({ type: "compaction_end", reason: "threshold" });
    logger.event({ type: "agent_settled", aborted: true });

    const text = output.join("");
    expect(text).toContain("retry succeeded (attempt 1)");
    expect(text).toContain("compacting the session (threshold)");
    expect(text).toContain("compaction finished (threshold)");

    const errorText = errors.join("");
    expect(errorText).toContain(
      "[harness] warning: retrying after an error (attempt 1/3): rate limited"
    );
    expect(errorText).toContain("[harness] warning: agent run aborted");
  });

  test("flushes open assistant text before a log line", () => {
    const { output, logger } = createLogger({ prefix: "[issue-agent]" });
    logger.event(textDelta("partial"));
    logger.log("blocked: no plan");

    expect(output.join("")).toBe(
      "[issue-agent] assistant> partial\n[issue-agent] blocked: no plan\n"
    );
  });

  test("writes warnings and errors to stderr", () => {
    const { errors, output, logger } = createLogger();
    logger.warn("the budget is almost gone");
    logger.error("the run failed");

    expect(output.join("")).toBe("");
    expect(errors.join("")).toBe(
      "[harness] warning: the budget is almost gone\n[harness] error: the run failed\n"
    );
  });
});
