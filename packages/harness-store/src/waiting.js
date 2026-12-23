/**
 * Whether a session is waiting for its user's answer: its log ends with a
 * final assistant reply (not a tool call, an error or an abort) whose text
 * ends with a question, e.g. "Shall I continue?". Runtime-agnostic.
 *
 * A heuristic: the harness has no "ask the user" tool, so a question at the
 * end of the agent's turn is the signal. Closing markdown or quotes after the
 * question mark ("**Shall I?**", "(okay?)") still count.
 */

// Closing characters a question may be wrapped in at the end of a reply.
const TRAILING = /[\s*_`"'”’)\]]+$/u;

const replyText = (message) =>
  typeof message?.content === "string"
    ? message.content
    : (Array.isArray(message?.content) ? message.content : [])
        .filter((part) => part?.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n");

/** Whether session `entries` end with the agent asking its user something. */
const waitsForUser = (entries = []) => {
  const last = [...entries].reverse().find((entry) => entry?.type === "message");
  const message = last?.message;
  if (message?.role !== "assistant" || message.stopReason !== "stop") {
    return false;
  }
  return replyText(message).replace(TRAILING, "").endsWith("?");
};

export { waitsForUser };
