/** Labels and value lists shared by the Astro components and the elements. */

const SESSION_STATUS = { running: "Running", finished: "Finished", interrupted: "Interrupted" };

const TOOL_STATUS = { pending: "Running", done: "Done", error: "Failed" };

const ROLE_LABELS = { user: "You", assistant: "Assistant" };

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Tool arguments and results as display text. */
const formatValue = (value) =>
  typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2);

export { formatValue, ROLE_LABELS, SESSION_STATUS, THINKING_LEVELS, TOOL_STATUS };
