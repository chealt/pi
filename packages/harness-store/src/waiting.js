/**
 * Whether a session is waiting for its user's answer: its log ends with a
 * final assistant reply (not a tool call, an error or an abort) whose text
 * ends with a question, e.g. "Shall I continue?". Runtime-agnostic.
 *
 * A heuristic: the harness has no "ask the user" tool, so a question at the
 * end of the agent's turn is the signal. Closing markdown or quotes after the
 * question mark ("**Shall I?**", "(okay?)") still count. An entry after the
 * question that another session replaced this one, or that its user dismissed
 * the question, ends the wait.
 */

/** The custom entry the harness CLI appends to a session another one replaced. */
const NEXT_SESSION_ENTRY = "harness-next-session";
/** The custom entry recording that the user dismissed the session's question. */
const QUESTION_DISMISSED_ENTRY = "harness-question-dismissed";
const ENDS_WAIT = new Set([NEXT_SESSION_ENTRY, QUESTION_DISMISSED_ENTRY]);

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
  const last = entries.findLast(
    (entry) =>
      entry?.type === "message" || (entry?.type === "custom" && ENDS_WAIT.has(entry.customType))
  );
  const message = last?.message;
  if (message?.role !== "assistant" || message.stopReason !== "stop") {
    return false;
  }
  return replyText(message).replace(TRAILING, "").endsWith("?");
};

export { NEXT_SESSION_ENTRY, QUESTION_DISMISSED_ENTRY, waitsForUser };
