import {
  SESSION_ARTIFACTS_ENTRY,
  SESSION_ARTIFACT_EVENTS_ENTRY,
  artifactsFromEntries,
  newArtifactEvents,
} from "@chealt/harness-store/interface";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { detectArtifactEvents, detectArtifacts } from "./artifacts.js";

const KIND_OF_TYPE = { commit: "commits", issue: "issues", pr: "prs" };

// URL first, so a commit recorded before its push is recorded again with
// its link afterwards.
const artifactKey = (artifact) =>
  typeof artifact === "string" ? artifact : (artifact?.url ?? artifact?.ref);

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
  constructor({ cwd, store, sessionId, entries, resolveCommit }) {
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
    this.resolveCommit = resolveCommit;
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

  appendMessage(message) {
    const id = super.appendMessage(message);
    if (message?.role === "toolResult") {
      this.recordArtifacts();
    }
    return id;
  }

  /**
   * Record the commits, issues and pull requests the session's tool calls
   * produced and that aren't recorded yet, as one session-artifacts entry,
   * and what the tool calls did to them, as one artifact-events entry.
   */
  recordArtifacts() {
    const entries = this.getEntries();
    const recorded = artifactsFromEntries(entries);
    const added = { commits: [], issues: [], prs: [] };
    for (const artifact of detectArtifacts(entries, { resolveCommit: this.resolveCommit })) {
      const kind = KIND_OF_TYPE[artifact.type];
      const key = artifactKey(artifact);
      if (kind && !recorded[kind].some((known) => artifactKey(known) === key)) {
        recorded[kind].push(artifact);
        added[kind].push(artifact);
      }
    }
    if (Object.values(added).some((list) => list.length > 0)) {
      this.appendCustomEntry(SESSION_ARTIFACTS_ENTRY, added);
    }
    const events = newArtifactEvents(entries, detectArtifactEvents(entries));
    if (events.length > 0) {
      this.appendCustomEntry(SESSION_ARTIFACT_EVENTS_ENTRY, { events });
    }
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
