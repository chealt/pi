import { SessionManager } from "@earendil-works/pi-coding-agent";

/**
 * A `SessionManager` that commits every entry to a `SessionStore`.
 *
 * The manager keeps the same in-memory tree as pi's in-memory manager, so
 * branching, compaction and context building behave exactly as they do in
 * the default harness. The difference is persistence: `_persist()` writes
 * the entry to the store and fsyncs it before returning, so an entry the
 * agent has already acted on survives a crash.
 *
 * One manager is one session. Operations that would switch or create a
 * session file (`setSessionFile`, `newSession`, `createBranchedSession`)
 * are not supported; open a new manager for a new session.
 */
class DurableSessionManager extends SessionManager {
  constructor({ cwd, store, sessionId, entries }) {
    const loaded = entries ?? (sessionId === undefined ? undefined : store.read(sessionId));
    if (sessionId !== undefined && loaded?.[0]?.type === "session" && loaded[0].id !== sessionId) {
      throw new Error(
        `Session ${sessionId} in the store has header id ${loaded[0].id}; the store is corrupt`
      );
    }
    super(
      cwd,
      undefined,
      undefined,
      false,
      sessionId === undefined ? undefined : { id: sessionId },
      loaded
    );
    this.store = store;
    this.sessionKey = this.getSessionId();
    const header = this.getHeader();
    if (loaded === undefined || loaded.length === 0) {
      if (header !== null) {
        store.write(this.sessionKey, [header]);
      }
    } else if (entries !== undefined) {
      // Seed the store with the entries the caller supplied, so the first
      // append (a repair, for example) has a session to append to.
      store.write(
        this.sessionKey,
        header === null ? this.getEntries() : [header, ...this.getEntries()]
      );
    }
  }

  _persist(entry) {
    if (this.store === undefined) {
      return;
    }
    this.store.append(this.sessionKey, entry);
  }

  isPersisted() {
    return true;
  }

  newSession(options) {
    if (this.store === undefined) {
      return super.newSession(options);
    }
    throw new Error("A DurableSessionManager is one session; open a new manager for a new session");
  }

  setSessionFile() {
    throw new Error("A DurableSessionManager does not use session files");
  }

  createBranchedSession() {
    throw new Error("A DurableSessionManager does not create session files");
  }
}

export { DurableSessionManager };
