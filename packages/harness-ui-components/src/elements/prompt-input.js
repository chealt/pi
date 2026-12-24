import { define, PiElement } from "./element.js";

/**
 * Adds sending and aborting to a prompt rendered by `PromptInput.astro`.
 * Sending (the button or Ctrl/Cmd+Enter) fires `pi-prompt` with `{ text }`;
 * the abort button, shown while running, fires `pi-abort`.
 */
class PiPromptInput extends PiElement {
  static tag = "pi-prompt-input";
  static events = { submit: "onSubmit", click: "onClick", keydown: "onKeydown" };

  get running() {
    return this.hasAttribute("running");
  }

  set running(running) {
    this.toggleAttribute("running", running);
    this.querySelector('[data-action="abort"]').hidden = !running;
    this.#sync();
  }

  get disabled() {
    return this.hasAttribute("disabled");
  }

  set disabled(disabled) {
    this.toggleAttribute("disabled", disabled);
    this.querySelector("textarea").disabled = disabled;
    this.#sync();
  }

  send() {
    const textarea = this.querySelector("textarea");
    const text = textarea.value.trim();
    if (text === "" || this.running || this.disabled) {
      return;
    }
    textarea.value = "";
    this.emit("pi-prompt", { text });
  }

  onSubmit(event) {
    // A button elsewhere on the page posts the form for its own purpose.
    if (event.submitter && !this.contains(event.submitter)) {
      return;
    }
    event.preventDefault();
    // A posting form's abort button submits too; its click already aborted.
    if (event.submitter?.dataset.action === "abort") {
      return;
    }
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

  #sync() {
    this.querySelector(".send").disabled = this.running || this.disabled;
  }
}

define(PiPromptInput);

export { PiPromptInput };
