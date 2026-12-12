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
 * - `POST /v1/auth/github-actions` with `{ token }` (a GitHub Actions OIDC
 *   token) → `200 { token, expiresAt }`, a short-lived sync token.
 */

const PROTOCOL_VERSION = 1;
const SYNC_PREFIX = "/v1/sync/sessions";
const ACCESS_PREFIX = "/v1/sync/access";
/** Path segment for each access-list target kind, and the entry field it fills. */
const ACCESS_KINDS = { recipients: "recipientId", groups: "groupId" };
const HARNESS_CONFIG_ENTRY = "chealt-harness-config";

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

/**
 * Session metadata uploaded with every push: where it runs, its working
 * directory, the effective model, thinking level and tools config, and its
 * status.
 */
const sessionMetadata = (entries, origin) => {
  const header = entries[0] ?? {};
  const model = entries.findLast((entry) => entry?.type === "model_change");
  const thinking = entries.findLast((entry) => entry?.type === "thinking_level_change");
  const config = entries.findLast(
    (entry) => entry?.type === "custom" && entry.customType === HARNESS_CONFIG_ENTRY
  );
  return {
    cwd: header.cwd,
    origin,
    model: model === undefined ? undefined : `${model.provider}/${model.modelId}`,
    thinkingLevel: thinking?.thinkingLevel,
    tools: config?.data?.tools,
    status: sessionStatus(entries),
  };
};

export {
  ACCESS_KINDS,
  ACCESS_PREFIX,
  HARNESS_CONFIG_ENTRY,
  PROTOCOL_VERSION,
  SYNC_PREFIX,
  sameEntry,
  sessionMetadata,
  sessionStatus,
};
