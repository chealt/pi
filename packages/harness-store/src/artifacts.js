/**
 * Session artifacts: the commits, issues and pull requests a session
 * produced. They are optional session metadata; a session (or metadata
 * object) without them has no artifacts, so older sessions keep working.
 *
 * Artifacts persist in the session log itself, as custom entries of type
 * `SESSION_ARTIFACTS_ENTRY`, so every `SessionStore` keeps them without a
 * schema change. Runtime-agnostic: no file system or process APIs.
 *
 * An artifact is a string (a commit SHA, an issue or PR URL) or an object;
 * objects are identified by their `url`, else by their JSON.
 *
 * @typedef {string | { url?: string, [key: string]: unknown }} Artifact
 * @typedef {object} SessionArtifacts
 * @property {Artifact[]} commits
 * @property {Artifact[]} issues
 * @property {Artifact[]} prs
 */

const SESSION_ARTIFACTS_ENTRY = "session_artifacts";
const ARTIFACT_KINDS = ["commits", "issues", "prs"];

const artifactKey = (artifact) =>
  typeof artifact === "string"
    ? artifact
    : typeof artifact?.url === "string"
      ? artifact.url
      : JSON.stringify(artifact);

const isArtifact = (artifact) =>
  (typeof artifact === "string" && artifact !== "") ||
  (artifact !== null && typeof artifact === "object" && !Array.isArray(artifact));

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

/** Empty artifact lists. */
const emptyArtifacts = () => ({ commits: [], issues: [], prs: [] });

/**
 * Merge artifact sets in order, dropping duplicates (first one wins) and
 * anything that isn't an artifact. Missing sets and kinds count as empty.
 *
 * @param {...(Partial<SessionArtifacts> | undefined | null)} sets
 * @returns {SessionArtifacts}
 */
const mergeArtifacts = (...sets) => {
  const merged = emptyArtifacts();
  for (const kind of ARTIFACT_KINDS) {
    const seen = new Set();
    for (const set of sets) {
      const list = set?.[kind];
      if (!Array.isArray(list)) {
        continue;
      }
      for (const artifact of list) {
        if (!isArtifact(artifact)) {
          continue;
        }
        const key = artifactKey(artifact);
        if (!seen.has(key)) {
          seen.add(key);
          merged[kind].push(artifact);
        }
      }
    }
  }
  return merged;
};

/** The artifacts in session metadata; empty lists when the field is missing. */
const sessionArtifacts = (metadata) => mergeArtifacts(metadata?.artifacts);

/** The artifacts recorded in a session's entries. */
const artifactsFromEntries = (entries = []) =>
  mergeArtifacts(
    ...entries
      .filter((entry) => entry?.type === "custom" && entry.customType === SESSION_ARTIFACTS_ENTRY)
      .map((entry) => entry.data)
  );

/**
 * Record artifacts in a session. Appends one entry with only the artifacts
 * the session doesn't have yet, and nothing when there are none.
 *
 * @param {import("./session-store.js").SessionStore} store
 * @param {string} id
 * @param {Partial<SessionArtifacts>} artifacts
 * @returns {SessionArtifacts} All the session's artifacts afterwards
 */
const appendArtifacts = (store, id, artifacts) => {
  const entries = store.read(id);
  if (entries === undefined) {
    throw new Error(`No session ${id} in this store`);
  }
  const current = artifactsFromEntries(entries);
  const known = Object.fromEntries(
    ARTIFACT_KINDS.map((kind) => [kind, new Set(current[kind].map(artifactKey))])
  );
  const incoming = mergeArtifacts(artifacts);
  const added = Object.fromEntries(
    ARTIFACT_KINDS.map((kind) => [
      kind,
      incoming[kind].filter((artifact) => !known[kind].has(artifactKey(artifact))),
    ])
  );
  if (ARTIFACT_KINDS.every((kind) => added[kind].length === 0)) {
    return current;
  }
  const leaf = entries.findLast(
    (entry) => entry?.type !== "session" && typeof entry?.id === "string"
  );
  store.append(id, {
    type: "custom",
    customType: SESSION_ARTIFACTS_ENTRY,
    id: newEntryId(entries),
    parentId: leaf?.id ?? null,
    timestamp: new Date().toISOString(),
    data: added,
  });
  return mergeArtifacts(current, added);
};

/** A session's artifacts, or `undefined` when the session doesn't exist. */
const readArtifacts = (store, id) => {
  const entries = store.read(id);
  return entries === undefined ? undefined : artifactsFromEntries(entries);
};

export {
  SESSION_ARTIFACTS_ENTRY,
  appendArtifacts,
  artifactsFromEntries,
  emptyArtifacts,
  mergeArtifacts,
  readArtifacts,
  sessionArtifacts,
};
