const INTERRUPTED_TOOL_RESULT =
  "This tool call was interrupted by a harness restart. Its result is unknown; verify before repeating a change.";

const toolCallParts = (message) => {
  if (message.role !== "assistant" || !Array.isArray(message.content)) {
    return [];
  }
  return message.content.filter((part) => part.type === "toolCall");
};

/**
 * Walk the active branch as the model sees it: the calls the transcript ends
 * on that have no result, and the results that belong to no call.
 *
 * pi leaves a reply that failed or was aborted out of the model's context
 * and never runs its tool calls, so they need no result. A call that a later
 * message follows can't be answered any more either: a result has to come
 * right after its call, and pi fills that gap itself.
 */
const matchToolCalls = (sessionManager) => {
  const branch = sessionManager.getBranch();
  const omitted = new Set();
  for (const entry of branch) {
    if (entry.type === "context_edit") {
      if (entry.replacement === null) {
        omitted.add(entry.targetId);
      } else {
        omitted.delete(entry.targetId);
      }
    }
  }
  let calls = new Map();
  let answered = new Set();
  const orphans = [];
  for (const entry of branch) {
    if (entry.type !== "message" || omitted.has(entry.id)) {
      continue;
    }
    const { message } = entry;
    if (message.role === "toolResult") {
      if (calls.has(message.toolCallId)) {
        answered.add(message.toolCallId);
      } else {
        orphans.push(entry);
      }
    } else if (message.role === "user" || message.role === "assistant") {
      const failed = message.stopReason === "error" || message.stopReason === "aborted";
      const parts = failed ? [] : toolCallParts(message);
      calls = new Map(
        parts.map((part) => [
          part.id,
          { entryId: entry.id, toolCallId: part.id, toolName: part.name },
        ])
      );
      answered = new Set();
    }
  }
  return { interrupted: [...calls.values()].filter((c) => !answered.has(c.toolCallId)), orphans };
};

/**
 * Tool calls on the active branch that a restart interrupted.
 *
 * A crash during a tool call leaves the assistant message that asked for it
 * in the session but no tool result. The model protocol requires one result
 * per call, so the harness must fill the gap before continuing.
 */
const interruptedToolCalls = (sessionManager) => matchToolCalls(sessionManager).interrupted;

const isRepairResult = ({ message }) =>
  message.isError === true && message.content?.[0]?.text === INTERRUPTED_TOOL_RESULT;

/**
 * Append an error result for every tool call a restart interrupted.
 *
 * The result says the call's outcome is unknown, so a resumed run verifies
 * before repeating a change whose side effect may already have happened.
 * Returns the calls that were repaired.
 *
 * Earlier versions also answered the calls of failed replies. The model API
 * rejects a transcript with such a result, so those are taken out of the
 * model's context.
 */
const repairInterruptedToolCalls = (sessionManager) => {
  const { interrupted, orphans } = matchToolCalls(sessionManager);
  for (const entry of orphans.filter(isRepairResult)) {
    sessionManager.appendContextEdit(entry.id, null);
  }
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
