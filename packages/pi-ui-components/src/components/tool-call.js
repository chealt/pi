import { PiElement, classNames, elementHtml, escapeHtml } from "../element.js";

const TAG = "pi-tool-call";

const format = (value) =>
  typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2);

const STATUS_LABELS = { pending: "Running", done: "Done", error: "Failed" };

/**
 * A tool call: `{ name, arguments, status: "pending" | "done" | "error",
 * result, error }`.
 */
const renderToolCall = (data = {}) => {
  const status = STATUS_LABELS[data.status] ? data.status : "pending";
  const output =
    status === "pending"
      ? ""
      : `<pre class="pi-tool-call__output" data-kind="${status === "error" ? "error" : "result"}">${escapeHtml(
          format(status === "error" ? (data.error ?? data.result) : data.result)
        )}</pre>`;
  return `<details class="${classNames("pi-tool-call", `pi-tool-call--${status}`)}"${
    status === "error" ? " open" : ""
  }><summary><span class="pi-tool-call__name">${escapeHtml(
    data.name
  )}</span> <span class="pi-tool-call__status" role="status">${STATUS_LABELS[status]}</span></summary><pre class="pi-tool-call__arguments">${escapeHtml(
    format(data.arguments)
  )}</pre>${output}</details>`;
};

const toolCallHtml = (data) => elementHtml(TAG, renderToolCall, data);

class PiToolCall extends PiElement {
  static tag = TAG;
  static render = renderToolCall;
  static defaults = { name: "", arguments: {}, status: "pending" };
}

export { PiToolCall, renderToolCall, toolCallHtml };
