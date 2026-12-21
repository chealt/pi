import { formatValue, previewText, toolSummary } from "../labels.js";
import { toolCallAnchor } from "../session-view.js";
import { define, PiElement, showStatus } from "./element.js";

/** Updates a tool call rendered by `ToolCall.astro` as it runs. */
class PiToolCall extends PiElement {
  static tag = "pi-tool-call";

  get status() {
    return this.dataset.status;
  }

  /**
   * Sets the tool name, arguments and the times (ms) it has, for a call
   * cloned from a template.
   */
  setCall({ id, name, arguments: args, startedAt, endedAt }) {
    if (startedAt !== undefined) {
      this.dataset.startedAt = String(startedAt);
    }
    if (endedAt !== undefined) {
      this.dataset.endedAt = String(endedAt);
    }
    if (id !== undefined) {
      this.dataset.toolCallId = id;
      this.id = toolCallAnchor(id);
    }
    this.querySelector(".name").textContent = name;
    this.querySelector(".args").textContent = toolSummary(args ?? {});
    this.querySelector(".arguments").textContent = formatValue(args ?? {});
  }

  /**
   * Shows artifact event tags (`artifactEventTag`: `{ label, href? }`) on
   * the call, leaving out those it shows already.
   */
  addEvents(tags) {
    const list = this.querySelector(".events");
    const shown = new Set([...list.children].map((item) => item.textContent));
    for (const tag of tags) {
      if (shown.has(tag.label)) {
        continue;
      }
      shown.add(tag.label);
      const item = this.ownerDocument.createElement("li");
      item.className = "chip mono";
      if (tag.href === undefined) {
        item.textContent = tag.label;
      } else {
        const link = this.ownerDocument.createElement("a");
        link.href = tag.href;
        link.rel = "noreferrer";
        link.textContent = tag.label;
        item.append(link);
      }
      list.append(item);
    }
    list.hidden = list.children.length === 0;
  }

  setResult(result) {
    this.#finish("done", result);
  }

  setError(error) {
    this.#finish("error", error);
  }

  /** Ends the call; a timed one ends now, unless it was given an end time. */
  #finish(status, value) {
    this.dataset.status = status;
    if (this.dataset.startedAt !== undefined) {
      this.dataset.endedAt ??= String(Date.now());
    }
    for (const label of this.querySelectorAll(".status-label")) {
      showStatus(label, status);
    }
    const failed = status === "error";
    const output = this.querySelector(".output");
    output.dataset.kind = failed ? "error" : "result";
    output.textContent = value === undefined ? "" : formatValue(value);
    const preview = this.querySelector(".preview");
    preview.textContent = value === undefined ? "" : previewText(value);
    for (const element of [output, preview]) {
      element.classList.toggle("error", failed);
      element.hidden = false;
    }
    if (failed) {
      this.querySelector("details").open = true;
    }
  }
}

define(PiToolCall);

export { PiToolCall };
