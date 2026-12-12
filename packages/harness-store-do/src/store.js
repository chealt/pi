import { assertSessionId } from "@chealt/harness-store/interface";

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS harness_sessions (id TEXT PRIMARY KEY, created_at TEXT NOT NULL)",
  `CREATE TABLE IF NOT EXISTS harness_entries (
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    entry TEXT NOT NULL,
    PRIMARY KEY (session_id, seq)
  )`,
];

/**
 * A `SessionStore` on a Durable Object's SQLite storage. Pass the object's
 * `ctx.storage`; the store uses `storage.sql` and `storage.transactionSync`.
 *
 * Durable Object SQLite writes are synchronous calls, and the runtime's
 * output gate holds back every response and outgoing request (the next
 * model call, a sync push) until the writes before it are durable. So an
 * entry `append()` returned from is committed before the agent acts on it,
 * the same guarantee `SqliteSessionStore` gives with `synchronous = FULL`.
 *
 * One row per entry, like `SqliteSessionStore`, keeps a long transcript
 * within the per-row size limit and lets `read()` load one session.
 */
class DurableObjectSessionStore {
  #sql;
  #transaction;

  constructor(storage) {
    if (storage?.sql === undefined) {
      throw new Error("DurableObjectSessionStore needs a SQLite-backed ctx.storage");
    }
    this.#sql = storage.sql;
    this.#transaction =
      typeof storage.transactionSync === "function"
        ? (work) => storage.transactionSync(work)
        : (work) => work();
    for (const statement of SCHEMA) {
      this.#sql.exec(statement);
    }
  }

  #has(id) {
    return this.#sql.exec("SELECT 1 FROM harness_sessions WHERE id = ?", id).toArray().length > 0;
  }

  read(id) {
    assertSessionId(id);
    if (!this.#has(id)) {
      return undefined;
    }
    return this.#sql
      .exec("SELECT seq, entry FROM harness_entries WHERE session_id = ? ORDER BY seq", id)
      .toArray()
      .map((row) => {
        try {
          return JSON.parse(row.entry);
        } catch {
          throw new Error(`Session ${id} has a corrupt entry at sequence ${row.seq}`);
        }
      });
  }

  write(id, entries) {
    assertSessionId(id);
    this.#transaction(() => {
      this.#sql.exec("DELETE FROM harness_entries WHERE session_id = ?", id);
      if (entries.length === 0) {
        this.#sql.exec("DELETE FROM harness_sessions WHERE id = ?", id);
        return;
      }
      this.#sql.exec(
        "INSERT OR IGNORE INTO harness_sessions (id, created_at) VALUES (?, ?)",
        id,
        new Date().toISOString()
      );
      entries.forEach((entry, sequence) => {
        this.#sql.exec(
          "INSERT INTO harness_entries (session_id, seq, entry) VALUES (?, ?, ?)",
          id,
          sequence,
          JSON.stringify(entry)
        );
      });
    });
  }

  append(id, entry) {
    assertSessionId(id);
    this.#transaction(() => {
      if (!this.#has(id)) {
        throw new Error(`No session ${id} in this store`);
      }
      const { seq } = this.#sql
        .exec(
          "SELECT COALESCE(MAX(seq), -1) + 1 AS seq FROM harness_entries WHERE session_id = ?",
          id
        )
        .one();
      this.#sql.exec(
        "INSERT INTO harness_entries (session_id, seq, entry) VALUES (?, ?, ?)",
        id,
        seq,
        JSON.stringify(entry)
      );
    });
  }

  list() {
    return this.#sql
      .exec("SELECT id FROM harness_sessions ORDER BY id")
      .toArray()
      .map((row) => row.id);
  }

  /** The storage belongs to the Durable Object; there is nothing to release. */
  close() {}
}

export { DurableObjectSessionStore };
