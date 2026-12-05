const PREFIX = "[harness]";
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
 * Print a readable, line-oriented trace of a durable harness session.
 *
 * Progress goes to stdout; warnings and failures go to stderr. Assistant
 * text streams as it is produced, so a caller can pipe stdout and still see
 * the same trace a maintainer sees in a CI log.
 *
 * Pass the logger to `openDurableHarness({ logger })` to subscribe it to the
 * session events. `log`, `warn` and `error` are available for caller-specific
 * phases such as a workflow's plan or delivery decisions.
 */
const createHarnessLogger = ({
  prefix = PREFIX,
  write = (text) => process.stdout.write(text),
  writeError = (text) => process.stderr.write(text),
} = {}) => {
  let textOpen = false;

  const endText = () => {
    if (textOpen) {
      write("\n");
      textOpen = false;
    }
  };

  const log = (message) => {
    endText();
    write(`${prefix} ${message}\n`);
  };

  const warn = (message) => {
    endText();
    writeError(`${prefix} warning: ${message}\n`);
  };

  const error = (message) => {
    endText();
    writeError(`${prefix} error: ${message}\n`);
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
          write(`${prefix} assistant> `);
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
        if (message.stopReason === "error") {
          error(
            `assistant stopped: error${message.errorMessage ? `: ${oneLine(message.errorMessage)}` : ""}`
          );
        } else if (message.stopReason === "aborted") {
          warn("assistant stopped: aborted");
        }
        break;
      }
      case "tool_execution_start": {
        const summary = summarizeArguments(sessionEvent.args);
        log(`tool ${sessionEvent.toolName}${summary === "" ? "" : `: ${summary}`}`);
        break;
      }
      case "tool_execution_end": {
        const duration = formatDuration(sessionEvent.durationMs);
        if (sessionEvent.isError) {
          const errorText = summarizeError(sessionEvent.result);
          error(
            `tool ${sessionEvent.toolName} failed${duration}${errorText === "" ? "" : `: ${errorText}`}`
          );
        } else {
          log(`tool ${sessionEvent.toolName} done${duration}`);
        }
        break;
      }
      case "auto_retry_start":
        warn(
          `retrying after an error (attempt ${sessionEvent.attempt}/${sessionEvent.maxAttempts}): ${oneLine(sessionEvent.errorMessage)}`
        );
        break;
      case "auto_retry_end":
        if (sessionEvent.success) {
          log(`retry succeeded (attempt ${sessionEvent.attempt})`);
        } else {
          error(
            `retry failed (attempt ${sessionEvent.attempt}): ${oneLine(sessionEvent.finalError ?? "unknown error")}`
          );
        }
        break;
      case "summarization_retry_scheduled":
        warn(
          `retrying summarization (attempt ${sessionEvent.attempt}/${sessionEvent.maxAttempts}): ${oneLine(sessionEvent.errorMessage)}`
        );
        break;
      case "summarization_retry_finished":
        log("summarization retry finished");
        break;
      case "compaction_start":
        log(`compacting the session (${sessionEvent.reason})`);
        break;
      case "compaction_end":
        if (sessionEvent.errorMessage !== undefined) {
          error(
            `compaction failed (${sessionEvent.reason}): ${oneLine(sessionEvent.errorMessage)}`
          );
        } else if (sessionEvent.aborted) {
          warn(`compaction aborted (${sessionEvent.reason})`);
        } else {
          log(`compaction finished (${sessionEvent.reason})`);
        }
        break;
      case "agent_settled":
        if (sessionEvent.aborted) {
          warn("agent run aborted");
        }
        break;
      default:
        break;
    }
  };

  return { log, warn, error, event, end: endText };
};

export {
  PREFIX,
  createHarnessLogger,
  formatDuration,
  oneLine,
  summarizeArguments,
  summarizeError,
  truncate,
};
