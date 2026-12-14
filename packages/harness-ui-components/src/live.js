/**
 * Connects a server-rendered session page to the harness: the elements'
 * events call the API, and the session's event stream updates the
 * elements in place.
 */
import { configUpdate, contentText, messagesFromEntries } from "./session-view.js";

/** Appends a message built by `messagesFromEntries` to a `<pi-transcript>`. */
const appendMessage = (transcript, message) => {
  transcript.addMessage(message.role);
  for (const block of message.blocks) {
    if (block.type === "text") {
      transcript.appendText(block.text);
    } else if (block.type === "thinking") {
      transcript.appendThinking(block.text);
    } else if (block.type === "tool") {
      const call = transcript.addToolCall(block);
      if (block.status === "error") {
        call.setError(block.error ?? block.result);
      } else if (block.status === "done") {
        call.setResult(block.result);
      }
    }
  }
};

const finishToolCall = (transcript, id, isError, value) => {
  const call = transcript.toolCall(id);
  if (isError) {
    call?.setError(value);
  } else {
    call?.setResult(value);
  }
};

/**
 * Wires the pi elements inside `root` to session `sessionId`:
 *
 * - `pi-prompt`, `pi-abort` and `pi-config-change` (as `configUpdate`)
 *   call `client`.
 * - The event stream, resumed after `lastEventId` (the index of the last
 *   entry the page rendered), adds entries and streams the running reply
 *   into `<pi-transcript>`, and keeps `<pi-prompt-input>` and the session's
 *   item in `<pi-session-list>` in step with the run.
 *
 * Options: `onStatus({ running })` and `onError(error)`. Returns `close()`.
 */
const connectSession = ({ root, client, sessionId, lastEventId, onStatus, onError }) => {
  const transcript = root.querySelector("pi-transcript");
  const promptInput = root.querySelector("pi-prompt-input");
  const sessionList = root.querySelector("pi-session-list");
  const report = (error) => onError?.(error);
  // The assistant message being streamed; its entry, when it comes, is
  // already on the page.
  let streaming = false;

  const listeners = {
    "pi-prompt": (event) => client.prompt(sessionId, event.detail.text).catch(report),
    "pi-abort": () => client.abort(sessionId).catch(report),
    "pi-config-change": (event) => {
      const update = configUpdate(event.detail);
      if (Object.keys(update).length > 0) {
        client.updateConfig(sessionId, update).catch(report);
      }
    },
  };
  for (const [type, listener] of Object.entries(listeners)) {
    root.addEventListener(type, listener);
  }

  const onEntry = (entry) => {
    const message = entry?.type === "message" ? entry.message : undefined;
    if (transcript === null || message === undefined) {
      return;
    }
    if (message.role === "toolResult") {
      finishToolCall(transcript, message.toolCallId, message.isError, contentText(message.content));
    } else if (message.role === "assistant" && streaming) {
      streaming = false;
    } else {
      for (const view of messagesFromEntries([entry])) {
        appendMessage(transcript, view);
      }
    }
  };

  const onAgent = (event) => {
    if (transcript === null) {
      return;
    }
    if (event.type === "message_start" && event.message?.role === "assistant") {
      streaming = true;
      transcript.addMessage("assistant");
      transcript.setStreaming(true);
    } else if (event.type === "message_update" && streaming) {
      const update = event.assistantMessageEvent ?? {};
      if (update.type === "text_delta") {
        transcript.appendText(update.delta);
      } else if (update.type === "thinking_delta") {
        transcript.appendThinking(update.delta);
      } else if (update.type === "toolcall_end") {
        transcript.addToolCall(update.toolCall);
      }
    } else if (event.type === "tool_execution_end") {
      const result =
        event.result?.content === undefined ? event.result : contentText(event.result.content);
      finishToolCall(transcript, event.toolCallId, event.isError, result);
    } else if (event.type === "agent_end") {
      transcript.setStreaming(false);
    }
  };

  const onRunStatus = ({ running }) => {
    if (promptInput !== null) {
      promptInput.running = running;
    }
    if (!running) {
      transcript?.setStreaming(false);
    }
    const listed = [...(sessionList?.querySelectorAll("[data-session-id]") ?? [])].some(
      (item) => item.dataset.sessionId === sessionId
    );
    if (listed) {
      sessionList.setStatus(sessionId, running ? "running" : "finished");
    }
    onStatus?.({ running });
  };

  const subscription = client.subscribe(
    sessionId,
    {
      onEntry,
      onAgent,
      onStatus: onRunStatus,
      onError: ({ message }) => report(new Error(message)),
    },
    { lastEventId }
  );

  return {
    close: () => {
      subscription.close();
      for (const [type, listener] of Object.entries(listeners)) {
        root.removeEventListener(type, listener);
      }
    },
  };
};

export { appendMessage, connectSession };
