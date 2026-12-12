/**
 * Turns harness session data (`GET /sessions`, `GET /sessions/:id`) into the
 * props the Astro components take, so a page and the live updates render
 * a session the same way.
 */

/** The text of a message's content: a string or text parts. */
const contentText = (content) =>
  typeof content === "string"
    ? content
    : (content ?? [])
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("");

/** Transcript blocks for an assistant message's content. */
const assistantBlocks = (content) =>
  (content ?? []).flatMap((part) => {
    if (part.type === "text") {
      return part.text === "" ? [] : [{ type: "text", text: part.text }];
    }
    if (part.type === "thinking") {
      return part.thinking === "" ? [] : [{ type: "thinking", text: part.thinking }];
    }
    if (part.type === "toolCall") {
      return [
        {
          type: "tool",
          id: part.id,
          name: part.name,
          arguments: part.arguments,
          status: "pending",
        },
      ];
    }
    return [];
  });

/** Applies a tool result message to the tool block with its call id. */
const applyToolResult = (messages, result) => {
  const text = contentText(result.content);
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.type === "tool" && block.id === result.toolCallId) {
        block.status = result.isError === true ? "error" : "done";
        block[result.isError === true ? "error" : "result"] = text;
        return;
      }
    }
  }
};

/**
 * The `Transcript.astro` messages of a session's entries: user and
 * assistant messages, with each tool call's result folded into its call.
 *
 * @returns {{ role: "user" | "assistant", blocks: any[] }[]}
 */
const messagesFromEntries = (entries = []) => {
  const messages = [];
  for (const entry of entries) {
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message?.role === "user") {
      messages.push({
        role: "user",
        blocks: [{ type: "text", text: contentText(message.content) }],
      });
    } else if (message?.role === "assistant") {
      const blocks = assistantBlocks(message.content);
      if (message.errorMessage) {
        blocks.push({ type: "text", text: message.errorMessage });
      }
      messages.push({ role: "assistant", blocks });
    } else if (message?.role === "toolResult") {
      applyToolResult(messages, message);
    }
  }
  return messages;
};

/** A session's title: its first prompt, shortened, or undefined. */
const sessionTitle = (entries = [], length = 80) => {
  const first = entries.find((entry) => entry?.type === "message" && entry.message.role === "user");
  const text = first === undefined ? "" : contentText(first.message.content).trim();
  if (text === "") {
    return undefined;
  }
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
};

/**
 * A session's `SessionList.astro` status from `running` and `needsResume`.
 *
 * @returns {"running" | "finished" | "interrupted"}
 */
const sessionStatus = ({ running, needsResume } = {}) => {
  if (running) {
    return "running";
  }
  return needsResume ? "interrupted" : "finished";
};

/**
 * The picker values (`ModelPicker`, `ThinkingPicker`, `ToolPicker`) for a
 * harness config `{ model, thinking, tools: { allow, deny } }`.
 */
const pickerValues = (config = {}) => ({
  model: config.model,
  thinking: config.thinking,
  tools: config.tools?.allow,
});

/**
 * The harness config update (`PATCH /sessions/:id/config`) for picker
 * values: "Default" (an empty or missing value) leaves the model or
 * thinking level as it is, and a tool list becomes `tools.allow`.
 */
const configUpdate = ({ model, thinking, tools } = {}) => {
  const update = {};
  if (model) {
    update.model = model;
  }
  if (thinking) {
    update.thinking = thinking;
  }
  if (tools !== undefined) {
    update.tools = { allow: tools };
  }
  return update;
};

export {
  configUpdate,
  contentText,
  messagesFromEntries,
  pickerValues,
  sessionStatus,
  sessionTitle,
};
