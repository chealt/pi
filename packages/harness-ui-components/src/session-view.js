/**
 * Turns harness session data (`GET /sessions`, `GET /sessions/:id`) into the
 * props the Astro components take, so a page and the live updates render
 * a session the same way.
 */
import { ARTIFACT_LABELS } from "./labels.js";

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

/** harness-store's `SESSION_ARTIFACT_EVENTS_ENTRY`. */
const ARTIFACT_EVENTS_ENTRY = "session_artifact_events";

/** The artifact events in a `session_artifact_events` entry, else none. */
const artifactEventsOf = (entry) =>
  entry?.type === "custom" &&
  entry.customType === ARTIFACT_EVENTS_ENTRY &&
  Array.isArray(entry.data?.events)
    ? entry.data.events.filter((event) => typeof event?.toolCallId === "string")
    : [];

const EVENT_NOUN = { pr: "PR", issue: "issue" };

/**
 * An artifact event (from `session_artifact_events`) as a tag on its tool
 * call: `{ label, href? }`, e.g. "PR #42 created", "force-pushed main",
 * "commit 1a2b3c4". Undefined when it isn't one.
 */
const artifactEventTag = (event) => {
  const { kind, action, ref, url } = event ?? {};
  if (typeof kind !== "string" || typeof action !== "string" || typeof ref !== "string") {
    return undefined;
  }
  const href = safeUrl(url);
  const withHref = (label) => (href ? { label, href } : { label });
  if (kind === "commit") {
    const sha = ref.slice(0, SHORT_SHA);
    return withHref(action === "created" ? `commit ${sha}` : `commit ${sha} ${action}`);
  }
  if (kind === "branch") {
    return withHref(`${action} ${ref}`);
  }
  const noun = EVENT_NOUN[kind] ?? kind;
  const target = `${noun} #${ref.split("#").pop()}`;
  return withHref(action === "commented" ? `commented on ${target}` : `${target} ${action}`);
};

/** Adds artifact event tags to the tool blocks with their call ids. */
const applyArtifactEvents = (messages, events) => {
  for (const event of events) {
    const tag = artifactEventTag(event);
    const block = messages
      .flatMap((message) => message.blocks)
      .find((candidate) => candidate.type === "tool" && candidate.id === event.toolCallId);
    if (tag !== undefined && block !== undefined) {
      block.events ??= [];
      if (!block.events.some((known) => known.label === tag.label)) {
        block.events.push(tag);
      }
    }
  }
};

/**
 * The `Transcript.astro` messages of a session's entries: user and
 * assistant messages, with each tool call's result folded into its call,
 * and its artifact events (`session_artifact_events` entries) as `events`
 * tags (`artifactEventTag`).
 *
 * @returns {{ role: "user" | "assistant", blocks: any[] }[]}
 */
const messagesFromEntries = (entries = []) => {
  const messages = [];
  for (const entry of entries) {
    applyArtifactEvents(messages, artifactEventsOf(entry));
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

/**
 * The element id of the tool call with `toolCallId` in a session log, so
 * other UI can link to it (`#tool-<toolCallId>`).
 */
const toolCallAnchor = (toolCallId) => `tool-${toolCallId}`;

const SHORT_SHA = 7;
const GITHUB_NUMBER = /\/(?:issues|pull)\/(\d+)(?:[/?#]|$)/;
const GITHUB_COMMIT = /\/commit\/([0-9a-f]{7,40})(?:[/?#]|$)/i;
const SHA = /^[0-9a-f]{7,40}$/i;
const REFERENCE = /^#(\d+)$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;

/** `url` when it is an http(s) URL, so a link can't run script. */
const safeUrl = (url) => {
  if (typeof url !== "string") {
    return undefined;
  }
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? url : undefined;
  } catch {
    return undefined;
  }
};

/** One artifact as `{ label, href? }`, or undefined when it isn't one. */
const artifactLink = (kind, artifact, repo) => {
  const value = typeof artifact === "string" ? artifact : artifact?.url;
  const href = safeUrl(value);
  const github = REPO.test(repo ?? "") ? `https://github.com/${repo}` : undefined;
  if (kind === "commits") {
    const sha =
      typeof artifact === "string" ? artifact : (artifact?.sha ?? artifact?.id ?? artifact?.ref);
    const fromUrl = href?.match(GITHUB_COMMIT)?.[1];
    const commit = fromUrl ?? (SHA.test(sha ?? "") ? sha : undefined);
    const label = artifact?.title ?? commit?.slice(0, SHORT_SHA) ?? href ?? value;
    return label === undefined
      ? undefined
      : { label, href: href ?? (commit && github && `${github}/commit/${commit}`) };
  }
  const number =
    artifact?.number ?? href?.match(GITHUB_NUMBER)?.[1] ?? value?.match(REFERENCE)?.[1];
  const label = artifact?.title ?? (number === undefined ? (href ?? value) : `#${number}`);
  const path = kind === "prs" ? "pull" : "issues";
  return label === undefined
    ? undefined
    : {
        label: String(label),
        href: href ?? (number !== undefined && github && `${github}/${path}/${number}`),
      };
};

const EVENT_KIND = { commits: "commit", issues: "issue", prs: "pr" };

/** A URL without its fragment, so comment anchors don't hide a match. */
const withoutFragment = (url) => (typeof url === "string" ? url.split("#")[0] : undefined);

/** Whether artifact `event` (a `session_artifact_events` event) is about this artifact. */
const isAbout = (event, kind, artifact, link) => {
  if (event?.kind !== EVENT_KIND[kind] || typeof event.ref !== "string") {
    return false;
  }
  if (kind === "commits") {
    const ref =
      typeof artifact === "string" ? artifact : (artifact?.sha ?? artifact?.id ?? artifact?.ref);
    const sha =
      typeof ref === "string" && SHA.test(ref) ? ref : link.href?.match(GITHUB_COMMIT)?.[1];
    return (
      typeof sha === "string" &&
      SHA.test(event.ref) &&
      (sha.startsWith(event.ref) || event.ref.startsWith(sha))
    );
  }
  const ref = typeof artifact === "string" ? artifact : artifact?.ref;
  return (
    (typeof ref === "string" && event.ref === ref) ||
    (link.href !== undefined && withoutFragment(event.url) === withoutFragment(link.href))
  );
};

/**
 * Every event about an artifact, in order, as `{ action, anchor }` links to
 * the tool calls (`#tool-<toolCallId>`) that did them, one per action and call.
 */
const eventsOf = (events, kind, artifact, link) => {
  const links = [];
  for (const event of events) {
    if (
      typeof event?.toolCallId === "string" &&
      event.toolCallId !== "" &&
      typeof event.action === "string" &&
      isAbout(event, kind, artifact, link)
    ) {
      const anchor = `#${toolCallAnchor(event.toolCallId)}`;
      if (!links.some((known) => known.action === event.action && known.anchor === anchor)) {
        links.push({ action: event.action, anchor });
      }
    }
  }
  return links;
};

/**
 * A session's artifacts (`{ commits, issues, prs }` from its metadata) as
 * groups of links for `SessionArtifacts.astro`, leaving out empty kinds.
 * Commit SHAs and `#n` references link to GitHub when `repo`
 * (`owner/name`, e.g. the session origin's) is known; only http(s) URLs
 * become links. With the session's artifact events (the synced metadata's
 * `artifacts.events` when present, else `events` from its
 * `session_artifact_events` entries), an artifact also gets `events`: every
 * event about it (created, pushed, rebased, commented, closed, ...) as
 * `{ action, anchor }`, `anchor` being its tool call's `#tool-<toolCallId>`.
 */
const artifactLinks = (artifacts, { repo, events = [] } = {}) => {
  const known = Array.isArray(artifacts?.events) ? artifacts.events : events;
  return ["commits", "issues", "prs"]
    .map((kind) => ({
      kind,
      label: ARTIFACT_LABELS[kind],
      links: (Array.isArray(artifacts?.[kind]) ? artifacts[kind] : [])
        .map((artifact) => {
          const link = artifactLink(kind, artifact, repo);
          if (link === undefined) {
            return undefined;
          }
          const href = link.href || undefined;
          const about = Array.isArray(known) ? eventsOf(known, kind, artifact, { href }) : [];
          return {
            label: link.label,
            ...(href ? { href } : {}),
            ...(about.length > 0 ? { events: about } : {}),
          };
        })
        .filter((link) => link !== undefined),
    }))
    .filter((group) => group.links.length > 0);
};

export {
  artifactEventTag,
  artifactEventsOf,
  artifactLinks,
  configUpdate,
  contentText,
  messagesFromEntries,
  pickerValues,
  sessionStatus,
  sessionTitle,
  toolCallAnchor,
};
