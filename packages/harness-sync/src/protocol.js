import {
  artifactEventsFromEntries,
  artifactsFromEntries,
  waitsForUser,
  usageFromEntries,
} from "@chealt/harness-store/interface";

/**
 * The sync protocol shared by `@chealt/harness-sync` (the client) and the
 * cloud sync server (#24). Runtime-agnostic: plain data and `fetch` types.
 *
 * A session is an append-only log: the header at sequence 0, then one entry
 * per sequence. The sequence of an entry is its index in the log. The server
 * acknowledges a prefix of the log; `sequence` is the length of that prefix.
 *
 * Endpoints (all JSON, `Authorization: Bearer <token>`):
 *
 * - `GET  /v1/sync/sessions/:id` →
 *   `200 { sequence, lastEntryId, metadata }`, or `404` when unknown.
 * - `POST /v1/sync/sessions/:id/entries` with
 *   `{ from, entries, metadata }` → `200 { sequence }`.
 *   `entries[i]` has sequence `from + i`. Entries the server already has
 *   must be identical (compared by `id`, and by `type` for the header);
 *   resending them is a no-op. Errors: `409 { code: "conflict" }` when an
 *   entry differs from the one the server has at that sequence, and
 *   `409 { code: "gap", sequence }` when `from` is past the server's sequence.
 * - `GET  /v1/sync/sessions/:id/entries?from=<n>` →
 *   `200 { from, entries, sequence, metadata }`. A page may hold fewer
 *   entries than `sequence - from`; the client asks again from the end.
 * - `GET    /v1/sync/access/:snapshotId` →
 *   `200 { entries: [{ snapshotId, recipientId | groupId, ciphertext }] }`.
 * - `PUT    /v1/sync/access/:snapshotId/(recipients|groups)/:id` with
 *   `{ ciphertext }` → `200 { snapshotId, recipientId | groupId, ciphertext }`.
 * - `DELETE /v1/sync/access/:snapshotId/(recipients|groups)/:id` →
 *   `200 { deleted: true | false }`.
 *   Access-list entries hold a snapshot key wrapped for one recipient or
 *   group. `ciphertext` is an opaque non-empty string (e.g. base64); the
 *   server stores and returns it verbatim and never sees plaintext keys.
 *   Other fields in the body are ignored and not stored.
 * - `PUT  /v1/prekeys/:userId/devices/:deviceId` with a prekey bundle
 *   `{ deviceId, identityKey, signedPrekey: { id, key, signature },
 *   oneTimePrekeys: [{ id, key }], registrationId?, kyberPrekey? }` →
 *   `200 { deviceId, oneTimePrekeys }` (the number stored). Replaces the
 *   device's previous bundle. `registrationId` (a positive integer) and
 *   `kyberPrekey` (`{ id, key, signature }`, a last-resort PQXDH prekey)
 *   are what libsignal needs to start a session; they are returned as given.
 * - `GET  /v1/prekeys/:userId/devices/:deviceId` → `200 { deviceId,
 *   oneTimePrekeyIds }`, the ids of the device's one-time prekeys not handed
 *   out yet, so the device can top them up. `404` when it has no bundle.
 * - `GET  /v1/prekeys/:userId` → `200 { userId, bundles }`, one bundle per
 *   device: `{ deviceId, identityKey, signedPrekey, oneTimePrekey?,
 *   registrationId?, kyberPrekey? }`. The returned one-time prekey is
 *   consumed; once exhausted it is omitted. The Kyber prekey is reused.
 *   `404` when the user has published no bundle.
 */

const PROTOCOL_VERSION = 1;
const SYNC_PREFIX = "/v1/sync/sessions";
const ACCESS_PREFIX = "/v1/sync/access";
/** Path segment for each access-list target kind, and the entry field it fills. */
const ACCESS_KINDS = { recipients: "recipientId", groups: "groupId" };
const HARNESS_CONFIG_ENTRY = "chealt-harness-config";
/**
 * The custom entry recording the working tree's git state at the end of a
 * turn: `{ remote, branch, head, uncommitted }` (the number of uncommitted
 * files). Code isn't carried between runners, so the UI warns from it.
 */
const HARNESS_GIT_STATE_ENTRY = "chealt-harness-git-state";
const PREKEY_PREFIX = "/v1/prekeys";
/** The account reader key: `GET`/`PUT` `<prefix>/:userId` (docs/architecture.md). */
const READER_KEY_PREFIX = "/v1/reader-key";
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

const isKeyId = (value) => typeof value === "string" && KEY_ID_PATTERN.test(value);
const isKey = (value) => typeof value === "string" && value.length > 0 && value.length <= 4096;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isOneTimePrekey = (value) => isObject(value) && isKeyId(value.id) && isKey(value.key);
const isSignedPrekey = (value) =>
  isObject(value) && isKeyId(value.id) && isKey(value.key) && isKey(value.signature);

const isRegistrationId = (value) => Number.isSafeInteger(value) && value > 0;

/** The optional libsignal fields of a bundle. Returns an error message, or `undefined`. */
const validateSignalFields = (bundle) => {
  if (bundle.registrationId !== undefined && !isRegistrationId(bundle.registrationId)) {
    return "invalid registrationId";
  }
  if (bundle.kyberPrekey !== undefined && !isSignedPrekey(bundle.kyberPrekey)) {
    return "invalid kyberPrekey: expected { id, key, signature }";
  }
  return undefined;
};

/**
 * Validates a published device prekey bundle. Returns an error message, or
 * `undefined` when valid.
 */
const validatePrekeyBundle = (bundle) => {
  if (!isObject(bundle)) {
    return "expected a prekey bundle object";
  }
  if (!isKeyId(bundle.deviceId)) {
    return "invalid deviceId";
  }
  if (!isKey(bundle.identityKey)) {
    return "invalid identityKey";
  }
  if (!isSignedPrekey(bundle.signedPrekey)) {
    return "invalid signedPrekey: expected { id, key, signature }";
  }
  if (!Array.isArray(bundle.oneTimePrekeys) || !bundle.oneTimePrekeys.every(isOneTimePrekey)) {
    return "invalid oneTimePrekeys: expected [{ id, key }]";
  }
  if (new Set(bundle.oneTimePrekeys.map(({ id }) => id)).size !== bundle.oneTimePrekeys.length) {
    return "duplicate one-time prekey id";
  }
  return validateSignalFields(bundle);
};

/**
 * Validates a fetched bundle (one device of a fetch response). Returns an
 * error message, or `undefined` when valid.
 */
const validateFetchedPrekeyBundle = (bundle) => {
  if (!isObject(bundle)) {
    return "expected a prekey bundle object";
  }
  if (!isKeyId(bundle.deviceId)) {
    return "invalid deviceId";
  }
  if (!isKey(bundle.identityKey)) {
    return "invalid identityKey";
  }
  if (!isSignedPrekey(bundle.signedPrekey)) {
    return "invalid signedPrekey";
  }
  if (bundle.oneTimePrekey !== undefined && !isOneTimePrekey(bundle.oneTimePrekey)) {
    return "invalid oneTimePrekey";
  }
  if ("oneTimePrekeys" in bundle) {
    return "a fetched bundle holds at most one oneTimePrekey";
  }
  return validateSignalFields(bundle);
};

/** How two entries at the same sequence are compared. */
const sameEntry = (a, b) =>
  a !== null &&
  b !== null &&
  typeof a === "object" &&
  typeof b === "object" &&
  a.type === b.type &&
  a.id === b.id;

/**
 * The status of a session from its log: `idle` when the last message is a
 * final assistant reply, `active` otherwise (a turn is running, or was
 * interrupted and will resume).
 */
const sessionStatus = (entries) => {
  const last = entries.findLast((entry) => entry?.type === "message");
  if (last === undefined) {
    return "idle";
  }
  const { message } = last;
  return message?.role === "assistant" && message.stopReason !== "toolUse" ? "idle" : "active";
};

/** An entry's time in ms (its ISO `timestamp`, else its message's), or undefined. */
const entryTime = (entry) => {
  const value = entry?.timestamp ?? entry?.message?.timestamp;
  const ms = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
};

/**
 * The tool calls in a session's log, in order: `{ name, toolCallId,
 * startedAt?, endedAt? }` from the `toolCall` parts of assistant messages,
 * timed (ms) by that message and by the call's `toolResult` entry. Not
 * `tools`, the tools config.
 */
const toolCallsFromEntries = (entries) => {
  const ended = new Map();
  for (const entry of entries) {
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message?.role === "toolResult" && typeof message.toolCallId === "string") {
      ended.set(message.toolCallId, entryTime(entry));
    }
  }
  return entries.flatMap((entry) => {
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message?.role !== "assistant" || !Array.isArray(message.content)) {
      return [];
    }
    const startedAt = entryTime(entry);
    return message.content
      .filter((part) => part?.type === "toolCall" && typeof part.id === "string")
      .map((part) => {
        const endedAt = ended.get(part.id);
        return {
          name: part.name,
          toolCallId: part.id,
          ...(startedAt === undefined ? {} : { startedAt }),
          ...(endedAt === undefined ? {} : { endedAt }),
        };
      });
  });
};

/**
 * Session metadata uploaded with every push: where it runs, its working
 * directory, the effective model, thinking level and tools config, its
 * status and, if it recorded any, its `artifacts` (`{ commits, issues, prs }`
 * from its `session_artifacts` entries), `toolCalls` and `artifactEvents`
 * (from its `session_artifact_events` entries), `git`, the last git state
 * it recorded (`HARNESS_GIT_STATE_ENTRY`), `waitingForUser: true` when its
 * last reply asks the user something (`waitsForUser` in harness-store),
 * and `usage`, its token use and cost (`usageFromEntries`). Those fields
 * are left out when empty, so older clients and servers see the metadata they expect. A
 * session that `ended` is idle, even when its log stops mid-turn (it was
 * handed off or quit during a tool call).
 */
const sessionMetadata = (entries, origin, { ended = false } = {}) => {
  const header = entries[0] ?? {};
  const model = entries.findLast((entry) => entry?.type === "model_change");
  const thinking = entries.findLast((entry) => entry?.type === "thinking_level_change");
  const config = entries.findLast(
    (entry) => entry?.type === "custom" && entry.customType === HARNESS_CONFIG_ENTRY
  );
  const artifacts = artifactsFromEntries(entries);
  const hasArtifacts = Object.values(artifacts).some((list) => list.length > 0);
  const toolCalls = toolCallsFromEntries(entries);
  const artifactEvents = artifactEventsFromEntries(entries);
  const usage = usageFromEntries(entries);
  const git = entries.findLast(
    (entry) => entry?.type === "custom" && entry.customType === HARNESS_GIT_STATE_ENTRY
  )?.data;
  return {
    cwd: header.cwd,
    origin,
    model: model === undefined ? undefined : `${model.provider}/${model.modelId}`,
    thinkingLevel: thinking?.thinkingLevel,
    tools: config?.data?.tools,
    status: ended ? "idle" : sessionStatus(entries),
    ...(waitsForUser(entries) ? { waitingForUser: true } : {}),
    ...(hasArtifacts ? { artifacts } : {}),
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    ...(artifactEvents.length > 0 ? { artifactEvents } : {}),
    ...(git === undefined ? {} : { git }),
    ...(usage === undefined ? {} : { usage }),
  };
};

/** The tools that change files in the working tree. */
const FILE_CHANGING_TOOLS = new Set(["edit", "write"]);

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * The warning to show before continuing a session elsewhere: code isn't
 * carried between runners, so uncommitted changes stay where they were
 * made. From the session's metadata (`sessionMetadata`):
 *
 * - its recorded git state, when it has one: `{ source: "git",
 *   uncommitted, message }`, or `undefined` when nothing is uncommitted;
 * - otherwise an estimate from the transcript, the file edits it made:
 *   `{ source: "transcript", edits, message }`, or `undefined` without any.
 */
const uncommittedCodeWarning = (metadata) => {
  const git = metadata?.git;
  if (isObject(git) && Number.isSafeInteger(git.uncommitted)) {
    if (git.uncommitted <= 0) {
      return undefined;
    }
    const where = typeof git.branch === "string" ? ` on ${git.branch}` : "";
    return {
      source: "git",
      uncommitted: git.uncommitted,
      message: `${plural(git.uncommitted, "uncommitted file")}${where} won't be carried over; commit and push them first.`,
    };
  }
  const toolCalls = Array.isArray(metadata?.toolCalls) ? metadata.toolCalls : [];
  const edits = toolCalls.filter((call) => FILE_CHANGING_TOOLS.has(call?.name)).length;
  if (edits === 0) {
    return undefined;
  }
  return {
    source: "transcript",
    edits,
    message: `The session made ${plural(edits, "file edit")} and didn't record its git state; any uncommitted changes won't be carried over.`,
  };
};

export {
  ACCESS_KINDS,
  ACCESS_PREFIX,
  HARNESS_CONFIG_ENTRY,
  HARNESS_GIT_STATE_ENTRY,
  KEY_ID_PATTERN,
  PREKEY_PREFIX,
  READER_KEY_PREFIX,
  PROTOCOL_VERSION,
  SYNC_PREFIX,
  sameEntry,
  sessionMetadata,
  sessionStatus,
  uncommittedCodeWarning,
  validateFetchedPrekeyBundle,
  validatePrekeyBundle,
};
export {
  BITBUCKET_PIPELINE_PATH,
  DEFAULT_PIPELINE,
  DEFAULT_WORKFLOW,
  GITHUB_WORKFLOW_PATH,
  bitbucketPipeline,
  githubWorkflow,
  runnerTemplate,
} from "./runner-templates.js";
