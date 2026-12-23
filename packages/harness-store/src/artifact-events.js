/**
 * Artifact events: what a session did to its commits, branches, issues and
 * pull requests, and when (created, pushed, force-pushed, rebased, merged,
 * closed, reopened, commented), each tied to the tool call that did it. They
 * let a session log show an artifact next to the tool call that made it,
 * where `session_artifacts` entries only say which artifacts a session has.
 *
 * Events persist in the session log as custom entries of type
 * `SESSION_ARTIFACT_EVENTS_ENTRY` with `data: { events }`. Sessions without
 * them have no events. Runtime-agnostic: no file system or process APIs.
 *
 * @typedef {object} ArtifactEvent
 * @property {"commit" | "branch" | "issue" | "pr"} kind
 * @property {string} action e.g. `created`, `pushed`, `force-pushed`,
 *   `rebased`, `merged`, `closed`, `reopened`, `commented`
 * @property {string} ref A commit SHA, a branch name, `owner/repo#n` (GitHub)
 *   or `<host>/owner/repo#n` (e.g. `bitbucket.org/owner/repo#n`)
 * @property {string} toolCallId The tool call that did it
 * @property {string} [timestamp] ISO time of the tool result
 * @property {string} [url]
 * @property {string} [repo] `owner/repo`
 * @property {string} [host] The repository's host when it isn't GitHub,
 *   e.g. `bitbucket.org`
 * @property {string} [branch]
 */

const SESSION_ARTIFACT_EVENTS_ENTRY = "session_artifact_events";

/** Identifies an event: one action on one artifact by one tool call. */
const artifactEventKey = (event) =>
  `${event.toolCallId}\u0000${event.kind}\u0000${event.action}\u0000${event.ref}`;

const isEvent = (event) =>
  event !== null &&
  typeof event === "object" &&
  ["kind", "action", "ref", "toolCallId"].every((key) => typeof event[key] === "string");

const newEntryId = (entries) => {
  const ids = new Set(entries.map((entry) => entry?.id));
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const id = globalThis.crypto.randomUUID().slice(0, 8);
    if (!ids.has(id)) {
      return id;
    }
  }
  return globalThis.crypto.randomUUID();
};

/**
 * The artifact events recorded in a session's entries, in order, without
 * duplicates or malformed ones.
 *
 * @returns {ArtifactEvent[]}
 */
const artifactEventsFromEntries = (entries = []) => {
  const seen = new Set();
  const events = [];
  for (const entry of entries) {
    if (entry?.type !== "custom" || entry.customType !== SESSION_ARTIFACT_EVENTS_ENTRY) {
      continue;
    }
    for (const event of Array.isArray(entry.data?.events) ? entry.data.events : []) {
      const key = isEvent(event) ? artifactEventKey(event) : undefined;
      if (key !== undefined && !seen.has(key)) {
        seen.add(key);
        events.push(event);
      }
    }
  }
  return events;
};

/**
 * The events in `events` that `entries` haven't recorded yet.
 *
 * @param {unknown[]} entries
 * @param {ArtifactEvent[]} events
 */
const newArtifactEvents = (entries, events) => {
  const seen = new Set(artifactEventsFromEntries(entries).map(artifactEventKey));
  return events.filter((event) => {
    if (!isEvent(event)) {
      return false;
    }
    const key = artifactEventKey(event);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

/**
 * Record artifact events in a session: appends one entry with the events it
 * doesn't have yet, and nothing when there are none.
 *
 * @param {import("./session-store.js").SessionStore} store
 * @param {string} id
 * @param {ArtifactEvent[]} events
 * @returns {ArtifactEvent[]} The events it added
 */
const appendArtifactEvents = (store, id, events) => {
  const entries = store.read(id);
  if (entries === undefined) {
    throw new Error(`No session ${id} in this store`);
  }
  const added = newArtifactEvents(entries, events);
  if (added.length === 0) {
    return added;
  }
  const leaf = entries.findLast(
    (entry) => entry?.type !== "session" && typeof entry?.id === "string"
  );
  store.append(id, {
    type: "custom",
    customType: SESSION_ARTIFACT_EVENTS_ENTRY,
    id: newEntryId(entries),
    parentId: leaf?.id ?? null,
    timestamp: new Date().toISOString(),
    data: { events: added },
  });
  return added;
};

export {
  SESSION_ARTIFACT_EVENTS_ENTRY,
  appendArtifactEvents,
  artifactEventKey,
  artifactEventsFromEntries,
  newArtifactEvents,
};
