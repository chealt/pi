/** Labels and value lists shared by the Astro components and the elements. */

const SESSION_STATUS = {
  running: "Running",
  waiting: "Waiting for you",
  finished: "Finished",
  interrupted: "Interrupted",
};

const TOOL_STATUS = { pending: "Running", done: "Done", error: "Failed" };

const ARTIFACT_LABELS = { commits: "Commits", issues: "Issues", prs: "Pull requests" };

const ROLE_LABELS = { user: "You", assistant: "Assistant" };

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Tool arguments and results as display text. */
const formatValue = (value) =>
  typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2);

/**
 * A tool call's arguments on one line, as the harness logs them: the
 * command, path, pattern, query or url, else the arguments as JSON.
 */
const toolSummary = (args, length = 200) => {
  if (args === undefined || args === null) {
    return "";
  }
  const candidate =
    typeof args === "object"
      ? (args.command ?? args.path ?? args.pattern ?? args.query ?? args.url)
      : args;
  const text = (typeof candidate === "string" ? candidate : JSON.stringify(args))
    .replace(/\s+/g, " ")
    .trim();
  if (text === "{}") {
    return "";
  }
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
};

/** A duration (ms) to read: "0.4 s", "12.0 s", "3 min 5 s". */
const formatDuration = (ms) => {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)} s`;
  }
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)} min ${whole % 60} s`;
};

export {
  ARTIFACT_LABELS,
  formatDuration,
  formatValue,
  ROLE_LABELS,
  SESSION_STATUS,
  THINKING_LEVELS,
  TOOL_STATUS,
  toolSummary,
};
