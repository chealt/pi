import { define, PiElement } from "./element.js";
import "./tool-call.js";

/**
 * Grows a transcript rendered by `Transcript.astro` as a run streams:
 * messages, text and thinking deltas, and tool calls.
 */
class PiTranscript extends PiElement {
  static tag = "pi-transcript";

  get #list() {
    return this.querySelector(".pi-transcript");
  }

  get #lastMessage() {
    return this.#list.lastElementChild;
  }

  /** Appends an empty message and returns it. */
  addMessage(role) {
    const message = this.cloneTemplate(`message-${role}`);
    this.#list.append(message);
    return message;
  }

  /** Marks the last message as being written, or none. */
  setStreaming(streaming) {
    for (const message of this.#list.children) {
      message.removeAttribute("aria-busy");
    }
    if (streaming && this.#lastMessage !== null) {
      this.#lastMessage.setAttribute("aria-busy", "true");
    }
  }

  /** Appends text to the last message's last text block. */
  appendText(delta) {
    this.#lastBlock("text", ".pi-transcript__text").append(delta);
  }

  /** Appends text to the last message's last thinking block. */
  appendThinking(delta) {
    this.#lastBlock("thinking", ".pi-transcript__thinking").querySelector("p").append(delta);
  }

  /** Appends a pending tool call to the last message and returns it. */
  addToolCall(call) {
    const element = this.cloneTemplate("tool");
    this.#blocks().append(element);
    element.setCall(call);
    return element;
  }

  /** The tool call element with this id. */
  toolCall(id) {
    return [...this.querySelectorAll("pi-tool-call")].find(
      (call) => call.dataset.toolCallId === id
    );
  }

  #blocks() {
    return (this.#lastMessage ?? this.addMessage("assistant")).querySelector(
      ".pi-transcript__blocks"
    );
  }

  #lastBlock(type, selector) {
    const blocks = this.#blocks();
    const last = blocks.lastElementChild;
    if (last?.matches(selector)) {
      return last;
    }
    const block = this.cloneTemplate(type);
    blocks.append(block);
    return block;
  }
}

define(PiTranscript);

export { PiTranscript };
