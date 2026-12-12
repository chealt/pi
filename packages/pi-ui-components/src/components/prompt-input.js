import { PiElement, elementHtml, escapeHtml } from "../element.js";

const TAG = "pi-prompt-input";

/**
 * A multi-line prompt: `{ running, disabled, placeholder }`. Sending (the
 * button or Ctrl/Cmd+Enter) fires `pi-prompt` with `{ text }`; while
 * `running`, the abort button fires `pi-abort`.
 */
const renderPromptInput = (data = {}) => {
  const disabled = data.disabled === true;
  const running = data.running === true;
  return `<form class="pi-prompt-input"><label class="pi-prompt-input__label"><span>Prompt</span><textarea name="text" rows="3" placeholder="${escapeHtml(
    data.placeholder ?? "Ask pi…"
  )}"${disabled ? " disabled" : ""}></textarea></label><div class="pi-prompt-input__actions">${
    running
      ? `<button type="button" class="pi-prompt-input__abort" data-action="abort">Abort</button>`
      : ""
  }<button type="submit" class="pi-prompt-input__send"${disabled || running ? " disabled" : ""}>Send</button></div></form>`;
};

const promptInputHtml = (data) => elementHtml(TAG, renderPromptInput, data);

class PiPromptInput extends PiElement {
  static tag = TAG;
  static render = renderPromptInput;
  static defaults = { running: false, disabled: false };
  static events = { submit: "onSubmit", click: "onClick", keydown: "onKeydown" };

  get #textarea() {
    return this.querySelector("textarea");
  }

  render() {
    // Keep what the user is typing across re-renders.
    const value = this.#textarea?.value ?? "";
    super.render();
    this.#textarea.value = value;
  }

  send() {
    const textarea = this.#textarea;
    const text = textarea.value.trim();
    if (text === "" || this.data.running || this.data.disabled) {
      return;
    }
    textarea.value = "";
    this.emit("pi-prompt", { text });
  }

  onSubmit(event) {
    event.preventDefault();
    this.send();
  }

  onClick(event) {
    if (event.target.closest('[data-action="abort"]') !== null) {
      this.emit("pi-abort", {});
    }
  }

  onKeydown(event) {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      this.send();
    }
  }
}

export { PiPromptInput, promptInputHtml, renderPromptInput };
