/**
 * Turns harness session data (`GET /sessions`, `GET /sessions/:id`) into the
 * props the Astro components take, so a page and the live updates render
 * a session the same way.
 */
import { ARTIFACT_LABELS, formatDuration } from "./labels.js";
import { addUsage, usageOf } from "./usage.js";

/** The text of a message's content: a string or text parts. */
const contentText = (content) =>
  typeof content === "string"
    ? content
    : (content ?? [])
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("");

/** An entry's time in ms (its ISO `timestamp`, else its message's), or undefined. */
const entryTime = (entry) => {
  const value = entry?.timestamp ?? entry?.message?.timestamp;
  const ms = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
};

/** `{ startedAt?, endedAt? }` with only the times that are known. */
const callTimes = (startedAt, endedAt) => ({
  ...(startedAt === undefined ? {} : { startedAt }),
  ...(endedAt === undefined ? {} : { endedAt }),
});

/**
 * Transcript blocks for an assistant message's content; its tool calls
 * started at `startedAt` (ms), the message's time.
 */
const assistantBlocks = (content, startedAt) =>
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
          ...callTimes(startedAt),
        },
      ];
    }
    return [];
  });

/** Applies a tool result message, made at `endedAt` (ms), to the tool block with its call id. */
const applyToolResult = (messages, result, endedAt) => {
  const text = contentText(result.content);
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.type === "tool" && block.id === result.toolCallId) {
        block.status = result.isError === true ? "error" : "done";
        block[result.isError === true ? "error" : "result"] = text;
        Object.assign(block, callTimes(undefined, endedAt));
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
  const tail = ref.split("#").pop();
  const target = `${noun} ${ref.includes("#") || /^\d+$/.test(tail) ? `#${tail}` : tail}`;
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
 * An assistant message with token use has its `usage` (`usage.js`), and a
 * user message the sum of its turn's: every assistant message until the
 * next prompt.
 *
 * @returns {{
 *   role: "user" | "assistant",
 *   blocks: any[],
 *   usage?: { input: number, output: number, cacheRead: number, cacheWrite: number, cost: number },
 * }[]}
 */
const messagesFromEntries = (entries = []) => {
  const messages = [];
  let turn;
  for (const entry of entries) {
    applyArtifactEvents(messages, artifactEventsOf(entry));
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message?.role === "user") {
      turn = {
        role: "user",
        blocks: [{ type: "text", text: contentText(message.content) }],
      };
      messages.push(turn);
    } else if (message?.role === "assistant") {
      const blocks = assistantBlocks(message.content, entryTime(entry));
      if (message.errorMessage) {
        blocks.push({ type: "text", text: message.errorMessage });
      }
      const usage = usageOf(message);
      messages.push(
        usage === undefined ? { role: "assistant", blocks } : { role: "assistant", blocks, usage }
      );
      if (turn !== undefined && usage !== undefined) {
        turn.usage = addUsage(turn.usage, usage);
      }
    } else if (message?.role === "toolResult") {
      applyToolResult(messages, message, entryTime(entry));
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
 * A session's `SessionList.astro` status from `running`, `needsResume` and
 * `waiting` (its last reply asks the user something).
 *
 * @returns {"running" | "waiting" | "finished" | "interrupted"}
 */
const sessionStatus = ({ running, needsResume, waiting } = {}) => {
  if (running) {
    return "running";
  }
  if (needsResume) {
    return "interrupted";
  }
  return waiting ? "waiting" : "finished";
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
const FULL_SHA_LENGTH = 40;
// Issue and PR pages: GitHub's `/issues/n` and `/pull/n`, Bitbucket's
// `/issues/n` and `/pull-requests/n`.
const ISSUE_NUMBER = /\/(?:issues|pull|pull-requests)\/(\d+)(?:[/?#]|$)/;
// Commit pages: GitHub's `/commit/sha`, Bitbucket's `/commits/sha`.
const COMMIT_URL = /\/commits?\/([0-9a-f]{7,40})(?:[/?#]|$)/i;
// The web paths of each host a repository can be on.
const HOST_PATHS = {
  "github.com": { commits: "commit", issues: "issues", prs: "pull" },
  "bitbucket.org": { commits: "commits", issues: "issues", prs: "pull-requests" },
};
const SHA = /^[0-9a-f]{7,40}$/i;
// Jira work item keys (`PROJ-12`), and their `<site>/browse/<key>` pages.
const JIRA_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const JIRA_PAGE = /\/browse\/([A-Z][A-Z0-9_]+-\d+)(?:[/?#]|$)/;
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

/**
 * The web page base of an artifact's repository and its host's paths: the
 * artifact's own `repo` and `host` when it has them, else the session's.
 * `host` defaults to GitHub; an unknown one gets no links.
 */
const repoPages = (artifact, repo, host) => {
  const own = typeof artifact === "object" && REPO.test(artifact?.repo ?? "");
  const [name, server] = own
    ? [artifact.repo, artifact.host ?? "github.com"]
    : [repo, host ?? "github.com"];
  const paths = Object.hasOwn(HOST_PATHS, server) ? HOST_PATHS[server] : undefined;
  return REPO.test(name ?? "") && paths
    ? { base: `https://${server}/${name}`, paths }
    : { base: undefined, paths: HOST_PATHS["github.com"] };
};

/** One artifact as `{ label, href? }`, or undefined when it isn't one. */
const artifactLink = (kind, artifact, repo, host) => {
  const value = typeof artifact === "string" ? artifact : artifact?.url;
  const href = safeUrl(value);
  const { base, paths } = repoPages(artifact, repo, host);
  if (kind === "commits") {
    const sha =
      typeof artifact === "string" ? artifact : (artifact?.sha ?? artifact?.id ?? artifact?.ref);
    const fromUrl = href?.match(COMMIT_URL)?.[1];
    const commit = fromUrl ?? (SHA.test(sha ?? "") ? sha : undefined);
    const label = artifact?.title ?? commit?.slice(0, SHORT_SHA) ?? href ?? value;
    // GitHub serves commit pages by full SHA only. A detected commit without
    // a URL was never seen pushed (or was amended or rebased first), so
    // GitHub may not have it: don't guess a link.
    const full = commit?.length === FULL_SHA_LENGTH ? commit : undefined;
    const unpushed = artifact?.type === "commit" && href === undefined;
    const guessed = !unpushed && full && base && `${base}/${paths.commits}/${full}`;
    return label === undefined
      ? undefined
      : { label, href: fromUrl === undefined || full ? (href ?? guessed) : undefined };
  }
  const number = artifact?.number ?? href?.match(ISSUE_NUMBER)?.[1] ?? value?.match(REFERENCE)?.[1];
  const ref = typeof artifact === "object" ? artifact?.ref : undefined;
  const key =
    href?.match(JIRA_PAGE)?.[1] ??
    (typeof ref === "string" && JIRA_KEY.test(ref) ? ref : undefined);
  const label = artifact?.title ?? (number === undefined ? (key ?? href ?? value) : `#${number}`);
  return label === undefined
    ? undefined
    : {
        label: String(label),
        href: href ?? (number !== undefined && base && `${base}/${paths[kind]}/${number}`),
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
      typeof ref === "string" && SHA.test(ref)
        ? ref
        : (safeUrl(typeof artifact === "string" ? artifact : artifact?.url) ?? link.href)?.match(
            COMMIT_URL
          )?.[1];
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
 * Every tool call that did something to an artifact, in log order, as
 * `{ action, anchor }` (`#tool-<toolCallId>`), from the session's artifact
 * events. A call is listed once per action.
 */
const toolCallsFor = (events, kind, artifact, link) => {
  const seen = new Set();
  const calls = [];
  for (const event of events) {
    if (
      typeof event?.toolCallId !== "string" ||
      event.toolCallId === "" ||
      typeof event.action !== "string" ||
      !isAbout(event, kind, artifact, link)
    ) {
      continue;
    }
    const key = `${event.toolCallId}\u0000${event.action}`;
    if (!seen.has(key)) {
      seen.add(key);
      calls.push({ action: event.action, anchor: `#${toolCallAnchor(event.toolCallId)}` });
    }
  }
  return calls;
};

/** How good a detected commit's link is: none 0, abbreviated SHA 1, full SHA 2. */
const commitLinkRank = (artifact) => {
  const sha = safeUrl(artifact?.url)?.match(COMMIT_URL)?.[1];
  return sha === undefined ? 0 : sha.length === FULL_SHA_LENGTH ? 2 : 1;
};

/**
 * Whether `artifact` is a detected commit that `list` also has recorded with
 * a better link: after its push, or with its full SHA (older sessions
 * recorded abbreviated ones, which GitHub doesn't serve).
 */
const isSupersededCommit = (artifact, list) =>
  artifact?.type === "commit" &&
  typeof artifact.ref === "string" &&
  list.some(
    (other) =>
      other !== artifact &&
      other?.type === "commit" &&
      other.ref === artifact.ref &&
      commitLinkRank(other) > commitLinkRank(artifact)
  );

/**
 * The host of a session origin's `repo`: `bitbucket.org` for sessions that
 * ran on Bitbucket Pipelines, else `undefined` (`github.com`).
 */
const originRepoHost = (origin) =>
  origin?.runtime === "bitbucket-pipelines" ? "bitbucket.org" : undefined;

/**
 * A session's artifacts (`{ commits, issues, prs }` from its metadata) as
 * groups of links for `SessionArtifacts.astro`, leaving out empty kinds.
 * Commit SHAs and `#n` references link to the artifact's repository (its
 * `repo` and `host`), else to `repo` (`owner/name`, e.g. the session
 * origin's) on `host` (`github.com` by default, or `bitbucket.org`); only http(s) URLs
 * become links. With the session's artifact `events` (from its
 * `session_artifact_events` entries or synced metadata), an artifact also
 * gets `toolCalls`: a `{ action, anchor }` link to every tool call that did
 * something to it (created, commented, ...), in log order.
 */
const artifactLinks = (artifacts, { repo, host, events = [] } = {}) =>
  ["commits", "issues", "prs"]
    .map((kind) => ({
      kind,
      label: ARTIFACT_LABELS[kind],
      links: (Array.isArray(artifacts?.[kind]) ? artifacts[kind] : [])
        .filter((artifact, _, list) => !isSupersededCommit(artifact, list))
        .map((artifact) => {
          const link = artifactLink(kind, artifact, repo, host);
          if (link === undefined) {
            return undefined;
          }
          const href = link.href || undefined;
          const toolCalls = Array.isArray(events)
            ? toolCallsFor(events, kind, artifact, { href })
            : [];
          return {
            label: link.label,
            ...(href ? { href } : {}),
            ...(toolCalls.length > 0 ? { toolCalls } : {}),
          };
        })
        .filter((link) => link !== undefined),
    }))
    .filter((group) => group.links.length > 0);

/**
 * The tool calls in a session's log, in order: `{ name, toolCallId,
 * startedAt?, endedAt? }`, from the `toolCall` parts of assistant messages,
 * timed (ms) by that message and by the call's `toolResult` entry.
 */
const toolCallsFromEntries = (entries) => {
  const list = Array.isArray(entries) ? entries : [];
  const ended = new Map();
  for (const entry of list) {
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message?.role === "toolResult" && typeof message.toolCallId === "string") {
      ended.set(message.toolCallId, entryTime(entry));
    }
  }
  return list.flatMap((entry) => {
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message?.role !== "assistant" || !Array.isArray(message.content)) {
      return [];
    }
    const startedAt = entryTime(entry);
    return message.content
      .filter((part) => part?.type === "toolCall")
      .map((part) => ({
        name: part.name,
        toolCallId: part.id,
        ...callTimes(startedAt, ended.get(part.id)),
      }));
  });
};

/**
 * Where each call sits on the session's tool time: the time at least one
 * tool was running, with the gaps between calls (the model thinking, the
 * user away) left out. `intervals` are `[start, end]` (ms); returns
 * `[start, length]` per interval as fractions of the whole, or undefined
 * when no tool took any time.
 */
const toolTimeline = (intervals) => {
  const busy = [];
  for (const [start, end] of [...intervals].sort((a, b) => a[0] - b[0])) {
    const last = busy.at(-1);
    if (last !== undefined && start <= last.end) {
      last.end = Math.max(last.end, end);
    } else {
      busy.push({ start, end });
    }
  }
  let total = 0;
  for (const span of busy) {
    span.offset = total;
    total += span.end - span.start;
  }
  if (total <= 0) {
    return undefined;
  }
  const at = (time) => {
    const span = busy.findLast((candidate) => candidate.start <= time);
    return span === undefined ? 0 : span.offset + Math.min(time, span.end) - span.start;
  };
  return intervals.map(([start, end]) => [at(start) / total, (at(end) - at(start)) / total]);
};

/**
 * The tools a session used, for `ToolsUsed.astro`: one group per tool name,
 * in the order first used, with a link (`#tool-<toolCallId>`) per call
 * numbered from 1. From the synced metadata's `toolCalls`, else (a local
 * harness, a session synced without them or before they were timed) the
 * tool calls in `entries`.
 *
 * Each link has a `description` ("bash call 2, 3.2 s"), `start` and
 * `length` (its place on the session's tool time, `toolTimeline`, as
 * fractions) and, when its call is timed, `duration` (ms); a call still
 * running lasts until `now`. Without times for every call, each takes an
 * equal slot in call order.
 */
const toolCallLinks = (toolCalls, entries, now = Date.now()) => {
  // Metadata synced before calls were timed loses to the entries, if readable.
  const fromEntries = toolCallsFromEntries(entries);
  const listed =
    Array.isArray(toolCalls) &&
    (fromEntries.length === 0 || toolCalls.every((call) => Number.isFinite(call?.startedAt)))
      ? toolCalls
      : fromEntries;
  const seen = new Set();
  const calls = listed.filter((call) => {
    const { name, toolCallId } = call ?? {};
    if (
      typeof name !== "string" ||
      name === "" ||
      typeof toolCallId !== "string" ||
      toolCallId === "" ||
      seen.has(toolCallId)
    ) {
      return false;
    }
    seen.add(toolCallId);
    return true;
  });
  const timed = calls.every((call) => Number.isFinite(call.startedAt));
  const intervals = timed
    ? calls.map(({ startedAt, endedAt }) => [
        startedAt,
        Math.max(startedAt, Number.isFinite(endedAt) ? endedAt : now),
      ])
    : [];
  const places =
    (timed ? toolTimeline(intervals) : undefined) ??
    calls.map((_, index) => [index / calls.length, 1 / calls.length]);
  const groups = new Map();
  calls.forEach((call, index) => {
    if (!groups.has(call.name)) {
      groups.set(call.name, []);
    }
    const links = groups.get(call.name);
    const [start, length] = places[index];
    const label = String(links.length + 1);
    const duration = timed ? intervals[index][1] - intervals[index][0] : undefined;
    links.push({
      label,
      anchor: `#${toolCallAnchor(call.toolCallId)}`,
      description:
        duration === undefined
          ? `${call.name} call ${label}`
          : `${call.name} call ${label}, ${formatDuration(duration)}`,
      start,
      length,
      ...(duration === undefined ? {} : { duration }),
    });
  });
  return [...groups].map(([name, links]) => ({ name, links }));
};

export {
  artifactEventTag,
  artifactEventsOf,
  artifactLinks,
  configUpdate,
  contentText,
  entryTime,
  messagesFromEntries,
  originRepoHost,
  pickerValues,
  sessionStatus,
  sessionTitle,
  toolCallAnchor,
  toolCallLinks,
};
