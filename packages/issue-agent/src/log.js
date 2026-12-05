const PREFIX = "[issue-agent]";
const MAX_SUMMARY_LENGTH = 200;
const MAX_ERROR_LENGTH = 500;

const oneLine = (value) => String(value).replace(/\s+/g, " ").trim();

const truncate = (text, length) => (text.length <= length ? text : `${text.slice(0, length)}...`);

const summarizeArguments = (args) => {
  if (args === undefined || args === null || typeof args !== "object") {
    return "";
  }
  const candidate = args.command ?? args.path ?? args.pattern ?? args.query ?? args.url;
  if (typeof candidate === "string") {
    return truncate(oneLine(candidate), MAX_SUMMARY_LENGTH);
  }
  try {
    return truncate(oneLine(JSON.stringify(args)), MAX_SUMMARY_LENGTH);
  } catch {
    return "";
  }
};

const summarizeError = (result) => {
  const content = result?.content;
  if (!Array.isArray(content)) {
    return "";
  }
  const text = content
    .map((item) => (typeof item?.text === "string" ? item.text : ""))
    .filter(Boolean)
    .join(" ");
  return text === "" ? "" : truncate(oneLine(text), MAX_ERROR_LENGTH);
};

const formatDuration = (durationMs) =>
  typeof durationMs === "number" ? ` (${(durationMs / 1000).toFixed(1)}s)` : "";

/**
 * Print a readable, line-oriented trace of an issue agent run.
 *
 * The GitHub workflow log is the only place a maintainer can watch the
 * agent, so every phase and every tool call gets a `[issue-agent]` line.
 * Assistant text streams between those lines instead of being buffered
 * until the end of the run.
 */
const createIssueAgentLogger = ({ write = (text) => process.stdout.write(text) } = {}) => {
  let textOpen = false;

  const endText = () => {
    if (textOpen) {
      write("\n");
      textOpen = false;
    }
  };

  const log = (message) => {
    endText();
    write(`${PREFIX} ${message}\n`);
  };

  const event = (sessionEvent) => {
    switch (sessionEvent.type) {
      case "agent_start":
        log("agent turn started");
        break;
      case "message_update": {
        const update = sessionEvent.assistantMessageEvent;
        if (update?.type !== "text_delta") {
          break;
        }
        if (!textOpen) {
          write(`${PREFIX} assistant> `);
          textOpen = true;
        }
        write(update.delta);
        break;
      }
      case "message_end": {
        const message = sessionEvent.message;
        if (message?.role !== "assistant") {
          break;
        }
        endText();
        if (message.stopReason === "error" || message.stopReason === "aborted") {
          log(
            `assistant stopped: ${message.stopReason}${message.errorMessage ? `: ${oneLine(message.errorMessage)}` : ""}`
          );
        }
        break;
      }
      case "tool_execution_start": {
        const summary = summarizeArguments(sessionEvent.args);
        log(`tool ${sessionEvent.toolName}${summary === "" ? "" : `: ${summary}`}`);
        break;
      }
      case "tool_execution_end": {
        const status = sessionEvent.isError ? "failed" : "done";
        const error = sessionEvent.isError ? summarizeError(sessionEvent.result) : "";
        log(
          `tool ${sessionEvent.toolName} ${status}${formatDuration(sessionEvent.durationMs)}${error === "" ? "" : `: ${error}`}`
        );
        break;
      }
      case "auto_retry_start":
        log(
          `retrying after an error (attempt ${sessionEvent.attempt}/${sessionEvent.maxAttempts}): ${oneLine(sessionEvent.errorMessage)}`
        );
        break;
      case "auto_retry_end":
        log(
          sessionEvent.success
            ? `retry succeeded (attempt ${sessionEvent.attempt})`
            : `retry failed (attempt ${sessionEvent.attempt}): ${oneLine(sessionEvent.finalError ?? "unknown error")}`
        );
        break;
      case "compaction_start":
        log(`compacting the session (${sessionEvent.reason})`);
        break;
      case "compaction_end":
        log(
          sessionEvent.errorMessage === undefined
            ? `compaction finished (${sessionEvent.reason})`
            : `compaction failed (${sessionEvent.reason}): ${oneLine(sessionEvent.errorMessage)}`
        );
        break;
      case "agent_settled":
        if (sessionEvent.aborted) {
          log("agent run aborted");
        }
        break;
      default:
        break;
    }
  };

  return { log, event, end: endText };
};

export {
  PREFIX,
  createIssueAgentLogger,
  formatDuration,
  oneLine,
  summarizeArguments,
  summarizeError,
  truncate,
};
