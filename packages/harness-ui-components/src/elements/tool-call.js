import { formatValue } from "../labels.js";
import { define, PiElement, showStatus } from "./element.js";

/** Updates a tool call rendered by `ToolCall.astro` as it runs. */
class PiToolCall extends PiElement {
  static tag = "pi-tool-call";

  get status() {
    return this.dataset.status;
  }

  /** Sets the tool name and arguments, for a call cloned from a template. */
  setCall({ id, name, arguments: args }) {
    if (id !== undefined) {
      this.dataset.toolCallId = id;
    }
    this.querySelector(".name").textContent = name;
    this.querySelector(".arguments").textContent = formatValue(args);
  }

  setResult(result) {
    this.#finish("done", result);
  }

  setError(error) {
    this.#finish("error", error);
  }

  #finish(status, value) {
    this.dataset.status = status;
    showStatus(this.querySelector(".status-label"), status);
    const output = this.querySelector(".output");
    output.dataset.kind = status === "error" ? "error" : "result";
    output.classList.toggle("error", status === "error");
    output.textContent = formatValue(value);
    output.hidden = false;
    if (status === "error") {
      this.querySelector("details").open = true;
    }
  }
}

define(PiToolCall);

export { PiToolCall };
