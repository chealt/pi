const INTERRUPTED_TOOL_RESULT =
  "This tool call was interrupted by a harness restart. Its result is unknown; verify before repeating a change.";

const toolCallParts = (message) => {
  if (message.role !== "assistant" || !Array.isArray(message.content)) {
    return [];
  }
  return message.content.filter((part) => part.type === "toolCall");
};

/**
 * Tool calls on the active branch that have no result.
 *
 * A crash during a tool call leaves the assistant message that asked for it
 * in the session but no tool result. The model protocol requires one result
 * per call, so the harness must fill the gap before continuing.
 */
const interruptedToolCalls = (sessionManager) => {
  const branch = sessionManager.getBranch();
  const answered = new Set();
  for (const entry of branch) {
    if (entry.type === "message" && entry.message.role === "toolResult") {
      answered.add(entry.message.toolCallId);
    }
  }
  const interrupted = [];
  for (const entry of branch) {
    if (entry.type !== "message") {
      continue;
    }
    for (const part of toolCallParts(entry.message)) {
      if (!answered.has(part.id)) {
        interrupted.push({
          entryId: entry.id,
          toolCallId: part.id,
          toolName: part.name,
        });
      }
    }
  }
  return interrupted;
};

/**
 * Append an error result for every tool call a restart interrupted.
 *
 * The result says the call's outcome is unknown, so a resumed run verifies
 * before repeating a change whose side effect may already have happened.
 * Returns the calls that were repaired.
 */
const repairInterruptedToolCalls = (sessionManager) => {
  const interrupted = interruptedToolCalls(sessionManager);
  for (const call of interrupted) {
    sessionManager.appendMessage({
      role: "toolResult",
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      content: [{ type: "text", text: INTERRUPTED_TOOL_RESULT }],
      isError: true,
      timestamp: Date.now(),
    });
  }
  return interrupted;
};

/**
 * Whether the transcript ends with a message the model still has to answer.
 *
 * `Agent.continue()` accepts a transcript whose last message is a user or
 * tool-result message. An assistant message means the run finished, so
 * there is nothing to resume.
 */
const needsResume = (sessionManager) => {
  const { messages } = sessionManager.buildSessionContext();
  const last = messages.at(-1);
  return last !== undefined && (last.role === "user" || last.role === "toolResult");
};

export { INTERRUPTED_TOOL_RESULT, interruptedToolCalls, needsResume, repairInterruptedToolCalls };
