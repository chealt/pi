/**
 * Connects a server-rendered session page to the harness: the elements'
 * events call the API, and the session's event stream updates the
 * elements in place.
 */
import { showStatus } from "./elements/element.js";
import {
  artifactEventTag,
  artifactEventsOf,
  artifactLinks,
  configUpdate,
  contentText,
  entryTime,
  messagesFromEntries,
  toolCallLinks,
} from "./session-view.js";
import { usageOf, usageRows } from "./usage.js";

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
      if (block.events !== undefined) {
        call.addEvents(block.events);
      }
      if (block.status === "error") {
        call.setError(block.error ?? block.result);
      } else if (block.status === "done") {
        call.setResult(block.result);
      }
    }
  }
  // A user message's turn usage is the sum of the assistant messages added after it.
  if (message.role === "assistant") {
    transcript.addUsage(message.usage);
  }
};

/**
 * A session's artifacts (`{ commits, issues, prs }`) as the element
 * `SessionArtifacts.astro` renders, made in `doc`, for artifacts only the
 * browser can read (an end-to-end encrypted session's). `repo` (on `host`,
 * GitHub by default) links commit SHAs and `#n` references; `events` (its artifact events) link
 * artifacts to every tool call that touched them. Null when there are none.
 */
const artifactsElement = (doc, artifacts, { repo, host, events } = {}) => {
  const groups = artifactLinks(artifacts, { repo, host, events });
  if (groups.length === 0) {
    return null;
  }
  const section = doc.createElement("section");
  section.className = "session-artifacts index-card tabular card stack tight";
  section.setAttribute("aria-label", "Artifacts");
  for (const group of groups) {
    const row = doc.createElement("div");
    row.className = "group row wrap";
    row.dataset.kind = group.kind;
    const heading = doc.createElement("h2");
    heading.className = "label caption";
    heading.textContent = group.label;
    const list = doc.createElement("ul");
    list.className = "unstyled-list row wrap";
    for (const link of group.links) {
      const item = doc.createElement("li");
      item.className = "mono";
      if (link.href === undefined) {
        item.textContent = link.label;
      } else {
        const anchor = doc.createElement("a");
        anchor.href = link.href;
        anchor.rel = "noreferrer";
        anchor.textContent = link.label;
        item.append(anchor);
      }
      for (const call of link.toolCalls ?? []) {
        const toolLink = doc.createElement("a");
        toolLink.href = call.anchor;
        toolLink.textContent = call.action;
        toolLink.setAttribute("aria-label", `${call.action} ${link.label} (tool call)`);
        item.append(" ", toolLink);
      }
      list.append(item);
    }
    row.append(heading, list);
    section.append(row);
  }
  return section;
};

/**
 * The tools a session used, as the element `ToolsUsed.astro` renders, made
 * in `doc`, for tool calls only the browser can read (an end-to-end
 * encrypted session's): from `toolCalls` (its metadata's), else `entries`.
 * Null when there are none.
 */
const toolsUsedElement = (doc, toolCalls, entries) => {
  const groups = toolCallLinks(toolCalls, entries);
  if (groups.length === 0) {
    return null;
  }
  const section = doc.createElement("section");
  section.className = "session-tools index-card tabular card stack tight";
  section.setAttribute("aria-label", "Tools used");
  for (const group of groups) {
    const row = doc.createElement("div");
    row.className = "group row";
    const heading = doc.createElement("h2");
    heading.className = "label caption mono";
    heading.textContent = group.name;
    const track = doc.createElement("ol");
    track.className = "track unstyled-list shrink";
    for (const link of group.links) {
      const item = doc.createElement("li");
      item.className = "call";
      item.style.setProperty("--start", String(link.start));
      item.style.setProperty("--length", String(link.length));
      const bar = doc.createElement("a");
      bar.className = "bar";
      bar.href = link.anchor;
      bar.setAttribute("aria-label", link.description);
      bar.title = link.description;
      item.append(bar);
      track.append(item);
    }
    row.append(heading, track);
    section.append(row);
  }
  return section;
};

/** The tool calls in `transcript`, in log order, as `toolCallLinks` takes them. */
const transcriptToolCalls = (transcript) =>
  [...transcript.querySelectorAll("pi-tool-call[data-tool-call-id]")].map((call) => {
    const time = (value) => (value === undefined ? undefined : Number(value));
    return {
      name: call.querySelector(".name")?.textContent ?? "",
      toolCallId: call.dataset.toolCallId,
      startedAt: time(call.dataset.startedAt),
      endedAt: time(call.dataset.endedAt),
    };
  });

/** The side panel's cards, in order; anything else in it comes after them. */
const CARDS = ["session-usage", "session-artifacts", "session-tools"];

const cardRank = (element) => CARDS.findIndex((name) => element.classList.contains(name));

/**
 * Puts `card` (a `sessionUsageElement`, `artifactsElement` or
 * `toolsUsedElement`) in its place in the page's side panel, instead of the
 * one it shows already; null removes that one (`name`, a card's class). Does
 * nothing on a page without a side panel.
 */
const placeCard = (root, name, card) => {
  const aside = root.querySelector(".side-layout .aside");
  if (aside === null) {
    return;
  }
  aside.querySelector(`.${name}`)?.remove();
  if (card === null) {
    return;
  }
  const rank = CARDS.indexOf(name);
  const next = [...aside.children].find((element) => {
    const other = cardRank(element);
    return other === -1 || other > rank;
  });
  aside.insertBefore(card, next ?? null);
};

/**
 * Re-renders the page's "Tools used" card from the tool calls in its
 * transcript, so a streamed call shows up as soon as it arrives, or removes
 * it when there are none. Does nothing on a page without a side panel.
 */
const refreshToolsUsed = (root) => {
  const transcript = root.querySelector("pi-transcript");
  if (transcript === null) {
    return;
  }
  const calls = transcriptToolCalls(transcript);
  placeCard(root, "session-tools", toolsUsedElement(transcript.ownerDocument, calls));
};

/**
 * A session's usage (`usage.js`) as the element `SessionUsage.astro`
 * renders, made in `doc`. Null without any.
 */
const sessionUsageElement = (doc, usage) => {
  if (usage === undefined) {
    return null;
  }
  const section = doc.createElement("section");
  section.className = "session-usage index-card tabular card stack tight";
  section.setAttribute("aria-label", "Usage");
  for (const row of usageRows(usage)) {
    const group = doc.createElement("div");
    group.className = "group row";
    const heading = doc.createElement("h2");
    heading.className = "label caption";
    heading.textContent = row.label;
    const value = doc.createElement("span");
    value.className = "value";
    value.textContent = row.value;
    group.append(heading, value);
    section.append(group);
  }
  return section;
};

/**
 * Re-renders the page's usage card from the usage in its transcript, so a
 * streamed message's tokens and cost count as soon as it ends. Does nothing on a page without a side panel.
 */
const refreshSessionUsage = (root) => {
  const transcript = root.querySelector("pi-transcript");
  if (transcript === null) {
    return;
  }
  const { ownerDocument, usage } = transcript;
  placeCard(root, "session-usage", sessionUsageElement(ownerDocument, usage));
};

const finishToolCall = (transcript, id, isError, value, endedAt) => {
  const call = transcript.toolCall(id);
  if (call === undefined) {
    return;
  }
  // A replayed result carries its time; a streamed one already ended as it happened.
  if (endedAt !== undefined && call.dataset.startedAt !== undefined) {
    call.dataset.endedAt ??= String(endedAt);
  }
  if (isError) {
    call.setError(value);
  } else {
    call.setResult(value);
  }
};

/** The entry the harness CLI appends to a session another one replaced. */
const NEXT_SESSION = "harness-next-session";
/** The entry recording that the user dismissed the session's question. */
const QUESTION_DISMISSED = "harness-question-dismissed";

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
 * Options: `onStatus({ running, status })`, with `status` the session's
 * `SessionList.astro` status (`running`, `interrupted`, `waiting` or
 * `finished`), which also shows in the page's `[data-session-status]`
 * label (a `Status.astro`),
 * `waitsForUser(entry)`, which tells whether a message entry leaves the
 * session waiting for its user's answer (harness-store's `waitsForUser`
 * of `[entry]`; by default none does), `initialStatus` (the rendered
 * page's status), `onError(error)`, `onNextSession(id)`
 * (the TUI replaced this session with session `id`: a new, resumed or
 * forked one; by default the page goes there), and `decrypt` for an
 * end-to-end encrypted session: `{ entry(entry, sequence), agent(event) }`,
 * each resolving to the plaintext, or to `undefined` to skip it. The
 * stream's entries and agent events then go through it in order. Returns
 * `close()`.
 */
const connectSession = ({
  root,
  client,
  sessionId,
  lastEventId,
  onStatus,
  waitsForUser = (/** @type {unknown} */ _entry) => false,
  initialStatus = "finished",
  onError,
  onNextSession = (id) => location.assign(`/sessions/${encodeURIComponent(id)}`),
  decrypt,
}) => {
  const transcript = root.querySelector("pi-transcript");
  const promptInput = root.querySelector("pi-prompt-input");
  const sessionList = root.querySelector("pi-session-list");
  const report = (error) => onError?.(error);
  // Assistant messages streamed from agent events whose entries haven't
  // come yet: those entries are already on the page. A count, not a flag:
  // with a sync server, the next message may start streaming before the
  // last one's entry is pushed.
  let streamed = 0;
  // Whether agent events are streaming a message now.
  let streaming = false;
  // Whether a run is going, and whether the last message asks the user.
  // An interrupted run stays so until a run starts.
  let running = false;
  let waiting = initialStatus === "waiting";
  let interrupted = initialStatus === "interrupted";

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
    if (entry?.type === "custom" && entry.customType === NEXT_SESSION) {
      const next = entry.data?.sessionId;
      if (typeof next === "string" && next !== "" && next !== sessionId) {
        onNextSession?.(next);
      }
      return;
    }
    if (entry?.type === "custom" && entry.customType === QUESTION_DISMISSED) {
      const wasWaiting = waiting;
      waiting = false;
      if (!running && wasWaiting) {
        showRunStatus();
      }
      return;
    }
    for (const event of artifactEventsOf(entry)) {
      const tag = artifactEventTag(event);
      if (tag !== undefined) {
        transcript?.toolCall(event.toolCallId)?.addEvents([tag]);
      }
    }
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message !== undefined) {
      const wasWaiting = waiting;
      waiting = waitsForUser(entry) === true;
      // A reply's entry may come after the run ended.
      if (!running && waiting !== wasWaiting) {
        showRunStatus();
      }
    }
    if (transcript === null || message === undefined) {
      return;
    }
    if (message.role === "toolResult") {
      finishToolCall(
        transcript,
        message.toolCallId,
        message.isError,
        contentText(message.content),
        entryTime(entry)
      );
    } else if (message.role === "assistant" && streamed > 0) {
      streamed -= 1;
    } else {
      for (const view of messagesFromEntries([entry])) {
        appendMessage(transcript, view);
      }
      refreshSessionUsage(root);
    }
    refreshToolsUsed(root);
  };

  const onAgent = (event) => {
    if (transcript === null) {
      return;
    }
    if (event.type === "message_start" && event.message?.role === "assistant") {
      streaming = true;
      streamed += 1;
      transcript.addMessage("assistant");
      transcript.setStreaming(true);
    } else if (event.type === "message_update" && streaming) {
      const update = event.assistantMessageEvent ?? {};
      if (update.type === "text_delta") {
        transcript.appendText(update.delta);
      } else if (update.type === "thinking_delta") {
        transcript.appendThinking(update.delta);
      } else if (update.type === "toolcall_end") {
        // Streamed now: its entry, with the message's time, comes later.
        transcript.addToolCall({ ...update.toolCall, startedAt: Date.now() });
        refreshToolsUsed(root);
      }
    } else if (event.type === "tool_execution_end") {
      const result =
        event.result?.content === undefined ? event.result : contentText(event.result.content);
      finishToolCall(transcript, event.toolCallId, event.isError, result);
      refreshToolsUsed(root);
    } else if (event.type === "message_end" && event.message?.role === "assistant") {
      streaming = false;
      transcript.addUsage(usageOf(event.message));
      refreshSessionUsage(root);
    } else if (event.type === "agent_end") {
      streaming = false;
      transcript.setStreaming(false);
    }
  };

  const showRunStatus = () => {
    let status = "finished";
    if (running) {
      status = "running";
    } else if (interrupted) {
      status = "interrupted";
    } else if (waiting) {
      status = "waiting";
    }
    const label = root.querySelector("[data-session-status] .status-label");
    if (label !== null) {
      showStatus(label, status);
    }
    const listed = [...(sessionList?.querySelectorAll("[data-session-id]") ?? [])].some(
      (item) => item.dataset.sessionId === sessionId
    );
    if (listed) {
      sessionList.setStatus(sessionId, status);
    }
    onStatus?.({ running, status });
  };

  const onRunStatus = (update) => {
    running = update.running === true;
    if (running) {
      interrupted = false;
    }
    if (promptInput !== null) {
      promptInput.running = running;
    }
    if (!running) {
      streaming = false;
      transcript?.setStreaming(false);
    }
    showRunStatus();
  };

  // With `decrypt`, each entry and agent event is decrypted, then handled
  // in the order the stream sent them.
  let queue = Promise.resolve();
  const decrypting = (handle, open) =>
    decrypt === undefined
      ? handle
      : (...args) => {
          const opened = Promise.resolve()
            .then(() => open(...args))
            .catch((error) => {
              report(error);
              return undefined;
            });
          queue = queue.then(async () => {
            const plain = await opened;
            if (plain !== undefined) {
              handle(plain);
            }
          });
        };

  const subscription = client.subscribe(
    sessionId,
    {
      onEntry: decrypting(onEntry, (entry, sequence) => decrypt.entry(entry, sequence)),
      onAgent: decrypting(onAgent, (event) => decrypt.agent(event)),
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

export {
  appendMessage,
  artifactsElement,
  connectSession,
  placeCard,
  refreshSessionUsage,
  refreshToolsUsed,
  sessionUsageElement,
  toolsUsedElement,
};
