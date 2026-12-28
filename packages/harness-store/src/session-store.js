/**
 * The `SessionStore` interface and the runtime-agnostic pieces every store
 * shares. Nothing here touches the file system or process APIs, so it runs
 * under Bun, Node and Cloudflare Workers.
 *
 * @typedef {object} SessionStore
 * @property {(id: string) => object[] | undefined} read The entries in append order, or `undefined`
 * @property {(id: string, entries: object[]) => void} write Replace a session
 * @property {(id: string, entry: object) => void} append Commit one entry before returning
 * @property {() => string[]} list The session ids
 * @property {() => void} [close] Release resources
 */

const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const assertSessionId = (id) => {
  if (typeof id !== "string" || !SESSION_ID_PATTERN.test(id)) {
    throw new Error(`Invalid session id: ${JSON.stringify(id)}`);
  }
};

/**
 * In-memory session storage, for tests and throwaway harnesses.
 *
 * A store holds the session header and its entries in append order, exactly
 * as the JSONL session format does. `read()` returns `undefined` when the
 * session does not exist.
 */
class MemorySessionStore {
  #logs = new Map();

  read(id) {
    assertSessionId(id);
    const log = this.#logs.get(id);
    return log === undefined ? undefined : [...log];
  }

  write(id, entries) {
    assertSessionId(id);
    this.#logs.set(id, [...entries]);
  }

  append(id, entry) {
    assertSessionId(id);
    const log = this.#logs.get(id);
    if (log === undefined) {
      throw new Error(`No session ${id} in this store`);
    }
    log.push(entry);
  }

  list() {
    return [...this.#logs.keys()];
  }

  close() {}
}

export { MemorySessionStore, SESSION_ID_PATTERN, assertSessionId };
export {
  SESSION_ARTIFACTS_ENTRY,
  appendArtifacts,
  artifactsFromEntries,
  emptyArtifacts,
  mergeArtifacts,
  readArtifacts,
  sessionArtifacts,
} from "./artifacts.js";
export {
  SESSION_ARTIFACT_EVENTS_ENTRY,
  appendArtifactEvents,
  artifactEventKey,
  artifactEventsFromEntries,
  newArtifactEvents,
} from "./artifact-events.js";
export { NEXT_SESSION_ENTRY, QUESTION_DISMISSED_ENTRY, waitsForUser } from "./waiting.js";
export { usageFromEntries } from "./usage.js";
