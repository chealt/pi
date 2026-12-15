// Live agent events (#248): what a running harness sends to
// `POST /v1/sync/sessions/:id/agent-events`, which the cloud's session
// Durable Object forwards to open `/events` streams as `agent` frames
// without storing them. They are transient: the pushed entries stay the
// record, and a dropped event only means the UI shows that output a little
// later, when its entry is pushed.

/**
 * The part of a pi agent event the UI renders
 * (harness-ui-components' `connectSession`), or `undefined` for events it
 * doesn't. Kept small: a `message_update` carries only its delta, not the
 * whole message so far.
 */
const agentEventForSync = (event) => {
  switch (event?.type) {
    case "message_start":
    case "message_end":
      return { type: event.type, message: { role: event.message?.role } };
    case "message_update": {
      const update = event.assistantMessageEvent;
      if (update?.type === "text_delta" || update?.type === "thinking_delta") {
        return {
          type: event.type,
          assistantMessageEvent: { type: update.type, delta: update.delta },
        };
      }
      if (update?.type === "toolcall_end") {
        return {
          type: event.type,
          assistantMessageEvent: { type: update.type, toolCall: update.toolCall },
        };
      }
      return undefined;
    }
    case "tool_execution_end":
      return {
        type: event.type,
        toolCallId: event.toolCallId,
        isError: event.isError,
        result: event.result,
      };
    case "agent_end":
      return { type: event.type };
    default:
      return undefined;
  }
};

const DEFAULT_INTERVAL_MS = 100;
const DEFAULT_MAX_QUEUE = 500;

/**
 * Batches agent events into `send(events)` calls: at most one in flight,
 * the next after `intervalMs`. Never blocks the caller, and drops events
 * rather than queueing more than `maxQueue` while the server is slow or
 * down; a failed send drops its batch (`onError(error)`).
 *
 * `add(event)` queues a pi agent event (trimmed by `agentEventForSync`),
 * `flush()` sends what's queued now and resolves when it's sent, and
 * `clear()` drops what's queued.
 */
const createAgentEventStreamer = ({
  send,
  intervalMs = DEFAULT_INTERVAL_MS,
  maxQueue = DEFAULT_MAX_QUEUE,
  onError,
}) => {
  let queue = [];
  let timer;
  let inFlight;

  const sendQueued = async () => {
    timer = undefined;
    while (inFlight !== undefined) {
      await inFlight;
    }
    if (queue.length === 0) {
      return;
    }
    const events = queue;
    queue = [];
    inFlight = Promise.resolve()
      .then(() => send(events))
      .catch((error) => onError?.(error))
      .finally(() => {
        inFlight = undefined;
      });
    await inFlight;
  };

  const add = (event) => {
    const trimmed = agentEventForSync(event);
    if (trimmed === undefined || queue.length >= maxQueue) {
      return;
    }
    queue.push(trimmed);
    timer ??= setTimeout(() => void sendQueued(), intervalMs);
  };

  const flush = async () => {
    clearTimeout(timer);
    await sendQueued();
  };

  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
    queue = [];
  };

  return { add, flush, clear };
};

export { agentEventForSync, createAgentEventStreamer };
