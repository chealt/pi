import { PiElement, classNames, elementHtml, escapeHtml } from "../element.js";
import { toolCallHtml } from "./tool-call.js";

const TAG = "pi-transcript";

const renderBlock = (block) => {
  if (block.type === "thinking") {
    return `<details class="pi-transcript__thinking"><summary>Thinking</summary><p>${escapeHtml(
      block.text
    )}</p></details>`;
  }
  if (block.type === "tool") {
    return toolCallHtml(block);
  }
  return `<p class="pi-transcript__text">${escapeHtml(block.text)}</p>`;
};

const ROLE_LABELS = { user: "You", assistant: "Assistant" };

/**
 * Messages: `{ messages: [{ role: "user" | "assistant", blocks }],
 * streaming }`. A block is `{ type: "text", text }`,
 * `{ type: "thinking", text }` or `{ type: "tool", …tool call data }`.
 * While `streaming`, the last message is marked as being written.
 */
const renderTranscript = (data = {}) => {
  const messages = data.messages ?? [];
  const items = messages.map((message, index) => {
    const live = data.streaming === true && index === messages.length - 1;
    return `<li class="${classNames(
      "pi-transcript__message",
      `pi-transcript__message--${message.role}`,
      live && "pi-transcript__message--streaming"
    )}"${live ? ' aria-busy="true"' : ""}><span class="pi-transcript__role">${escapeHtml(
      ROLE_LABELS[message.role] ?? message.role
    )}</span>${(message.blocks ?? []).map(renderBlock).join("")}</li>`;
  });
  return `<ol class="pi-transcript" aria-live="polite">${items.join("")}</ol>`;
};

const transcriptHtml = (data) => elementHtml(TAG, renderTranscript, data);

class PiTranscript extends PiElement {
  static tag = TAG;
  static render = renderTranscript;
  static defaults = { messages: [], streaming: false };
}

export { PiTranscript, renderTranscript, transcriptHtml };
