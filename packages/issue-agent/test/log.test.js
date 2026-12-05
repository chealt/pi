import { describe, expect, test } from "bun:test";
import {
  createIssueAgentLogger,
  formatDuration,
  summarizeArguments,
  summarizeError,
  truncate,
} from "../src/log.js";

const createLogger = () => {
  const output = [];
  const logger = createIssueAgentLogger({ write: (text) => output.push(text) });
  return { output, logger };
};

const textDelta = (delta) => ({
  type: "message_update",
  assistantMessageEvent: { type: "text_delta", delta },
});

describe("issue agent log summaries", () => {
  test("summarizes a bash command on one line", () => {
    expect(summarizeArguments({ command: "bun  test\n --watch" })).toBe("bun test --watch");
  });

  test("summarizes a file path", () => {
    expect(summarizeArguments({ path: "packages/issue-agent/src/agent.js" })).toBe(
      "packages/issue-agent/src/agent.js"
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

describe("createIssueAgentLogger", () => {
  test("streams assistant text and separates tool lines", () => {
    const { output, logger } = createLogger();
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
        "[issue-agent] assistant> I will run the tests.",
        "[issue-agent] tool bash: bun test",
        "[issue-agent] tool bash done (1.2s)",
        "",
      ].join("\n")
    );
  });

  test("logs a failed tool call with the error text", () => {
    const { output, logger } = createLogger();
    logger.event({
      type: "tool_execution_end",
      toolName: "bash",
      isError: true,
      result: { content: [{ type: "text", text: "exit code 1" }] },
    });

    expect(output.join("")).toContain("[issue-agent] tool bash failed: exit code 1");
  });

  test("logs retries, compaction and aborts", () => {
    const { output, logger } = createLogger();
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
    expect(text).toContain("retrying after an error (attempt 1/3): rate limited");
    expect(text).toContain("retry succeeded (attempt 1)");
    expect(text).toContain("compacting the session (threshold)");
    expect(text).toContain("compaction finished (threshold)");
    expect(text).toContain("agent run aborted");
  });

  test("flushes open assistant text before a log line", () => {
    const { output, logger } = createLogger();
    logger.event(textDelta("partial"));
    logger.log("blocked: no plan");

    expect(output.join("")).toBe(
      "[issue-agent] assistant> partial\n[issue-agent] blocked: no plan\n"
    );
  });
});
