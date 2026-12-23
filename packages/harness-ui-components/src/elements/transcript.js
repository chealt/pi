import { addUsage, usageDescription, usageLabel } from "../usage.js";
import { renderMarkdown } from "../markdown.js";
import { define, PiElement } from "./element.js";
import "./tool-call.js";

/** The usage a message element shows (`Message.astro`'s `.usage`), or undefined. */
const readUsage = (message) => {
  const json = message.querySelector(":scope > .usage")?.dataset.usage;
  try {
    return json ? JSON.parse(json) : undefined;
  } catch {
    return undefined;
  }
};

/** Shows `usage` on a message element. */
const showUsage = (message, usage) => {
  const line = message.querySelector(":scope > .usage");
  if (line === null || usage === undefined) {
    return;
  }
  line.dataset.usage = JSON.stringify(usage);
  line.title = usageDescription(usage);
  line.textContent = usageLabel(usage);
  line.hidden = false;
};

/**
 * Grows a transcript rendered by `Transcript.astro` as a run streams:
 * messages, text and thinking deltas, tool calls, and token use and cost.
 *
 * While "Follow output" is checked, the page scrolls to the bottom whenever
 * the transcript grows. Scrolling up unchecks it.
 */
class PiTranscript extends PiElement {
  static tag = "pi-transcript";
  static events = { change: "onChange" };

  #observer;
  /** The Markdown each streamed text block shows. */
  #sources = new WeakMap();
  #lastScrollY = 0;
  #onScroll = () => {
    const { scrollY, innerHeight } = window;
    // Still at the end: the page got shorter, the user didn't scroll up.
    const atEnd = scrollY + innerHeight >= document.documentElement.scrollHeight - 1;
    if (scrollY < this.#lastScrollY && !atEnd && this.#follow !== null) {
      this.#follow.checked = false;
    }
    this.#lastScrollY = scrollY;
  };

  connectedCallback() {
    super.connectedCallback();
    // Children may be parsed after the element connects.
    queueMicrotask(() => this.#startFollowing());
  }

  #startFollowing() {
    const toggle = this.querySelector(":scope > [data-follow]");
    if (toggle === null || this.#observer !== undefined || !this.isConnected) {
      return;
    }
    toggle.hidden = false;
    this.#observer = new MutationObserver(() => this.#scrollToEnd());
    this.#observer.observe(this.#list, { childList: true, subtree: true, characterData: true });
    this.#lastScrollY = window.scrollY;
    window.addEventListener("scroll", this.#onScroll, { passive: true });
    this.#scrollToEnd();
  }

  disconnectedCallback() {
    this.#observer?.disconnect();
    this.#observer = undefined;
    window.removeEventListener("scroll", this.#onScroll);
  }

  onChange(event) {
    if (event.target.matches("[data-follow] input")) {
      this.#scrollToEnd();
    }
  }

  /** The "Follow output" checkbox, if the transcript has one. */
  get #follow() {
    return this.querySelector(":scope > [data-follow] input");
  }

  #scrollToEnd() {
    if (this.#follow?.checked) {
      window.scrollTo(0, document.documentElement.scrollHeight);
      this.#lastScrollY = window.scrollY;
    }
  }

  get #list() {
    return this.querySelector(".messages");
  }

  get #lastMessage() {
    return this.#list.lastElementChild?.lastElementChild ?? null;
  }

  /** Appends an empty message and returns it, in a new turn after a user's. */
  addMessage(role) {
    let turn = this.#list.lastElementChild;
    if (role === "user" || turn === null) {
      turn = this.ownerDocument.createElement("li");
      turn.className = "turn stack";
      this.#list.append(turn);
    }
    const message = this.cloneTemplate(`message-${role}`);
    turn.append(message);
    return message;
  }

  /** Marks the last message as being written, or none. */
  setStreaming(streaming) {
    for (const message of this.#list.querySelectorAll(".message")) {
      message.removeAttribute("aria-busy");
    }
    if (streaming && this.#lastMessage !== null) {
      this.#lastMessage.setAttribute("aria-busy", "true");
    }
  }

  /**
   * Adds `usage` (`usage.js`) to the last message and to its turn's: the
   * last user message's.
   */
  addUsage(usage) {
    const last = this.#lastMessage;
    if (usage === undefined || last === null) {
      return;
    }
    showUsage(last, addUsage(readUsage(last), usage));
    const prompt = [...this.#list.querySelectorAll(".message.user")].at(-1);
    if (prompt !== undefined && prompt !== last) {
      showUsage(prompt, addUsage(readUsage(prompt), usage));
    }
  }

  /** The sum of every assistant message's usage, or undefined. */
  get usage() {
    return [...this.#list.querySelectorAll(".message.assistant")].reduce(
      (total, message) => addUsage(total, readUsage(message)),
      undefined
    );
  }

  /**
   * Appends text to the last message's last text block, an assistant's as
   * Markdown: its text so far is rendered again, since a delta can change
   * what came before it (closing a code block, say).
   */
  appendText(delta) {
    if (this.#lastMessage?.classList.contains("user")) {
      this.#lastBlock("text", ".text").append(delta);
      return;
    }
    const block = this.#lastBlock("markdown", ".text");
    const text = (this.#sources.get(block) ?? "") + delta;
    this.#sources.set(block, text);
    block.innerHTML = renderMarkdown(text);
  }

  /** Appends text to the last message's last thinking block. */
  appendThinking(delta) {
    const block = this.#lastBlock("thinking", ".thinking");
    block.querySelector(".body").append(delta);
    block.querySelector(".preview").append(delta);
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
    return (this.#lastMessage ?? this.addMessage("assistant")).querySelector(".blocks");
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
