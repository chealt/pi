import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { assertSessionId } from "./session-store.js";

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, created_at TEXT NOT NULL)",
  `CREATE TABLE IF NOT EXISTS entries (
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    entry TEXT NOT NULL,
    PRIMARY KEY (session_id, seq),
    FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
  )`,
];

/**
 * A session store in one SQLite database.
 *
 * The database runs in WAL mode with `synchronous = FULL`, so a commit that
 * `append()` returns from is on disk. One row per entry keeps the transcript
 * queryable and bounded in memory: `read()` loads only the session it is
 * asked for.
 */
class SqliteSessionStore {
  #db;
  #path;
  #closed = false;
  #hasSession;
  #nextSequence;
  #insertSession;
  #insertEntry;
  #selectEntries;
  #selectSessions;
  #deleteEntries;
  #deleteSession;

  constructor(path) {
    this.#path = path === ":memory:" ? path : resolve(path);
    if (this.#path !== ":memory:") {
      mkdirSync(dirname(this.#path), { recursive: true });
    }
    this.#db = new DatabaseSync(this.#path);
    this.#db.exec("PRAGMA journal_mode = WAL");
    this.#db.exec("PRAGMA synchronous = FULL");
    this.#db.exec("PRAGMA busy_timeout = 5000");
    this.#db.exec("PRAGMA foreign_keys = ON");
    for (const statement of SCHEMA) {
      this.#db.exec(statement);
    }
    this.#hasSession = this.#db.prepare("SELECT 1 AS present FROM sessions WHERE id = ?");
    this.#nextSequence = this.#db.prepare(
      "SELECT COALESCE(MAX(seq), -1) + 1 AS seq FROM entries WHERE session_id = ?"
    );
    this.#insertSession = this.#db.prepare(
      "INSERT OR IGNORE INTO sessions (id, created_at) VALUES (?, ?)"
    );
    this.#insertEntry = this.#db.prepare(
      "INSERT INTO entries (session_id, seq, entry) VALUES (?, ?, ?)"
    );
    this.#selectEntries = this.#db.prepare(
      "SELECT seq, entry FROM entries WHERE session_id = ? ORDER BY seq"
    );
    this.#selectSessions = this.#db.prepare("SELECT id FROM sessions ORDER BY id");
    this.#deleteEntries = this.#db.prepare("DELETE FROM entries WHERE session_id = ?");
    this.#deleteSession = this.#db.prepare("DELETE FROM sessions WHERE id = ?");
  }

  get path() {
    return this.#path;
  }

  read(id) {
    assertSessionId(id);
    if (this.#hasSession.get(id) === undefined) {
      return undefined;
    }
    return this.#selectEntries.all(id).map((row) => {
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
      this.#deleteEntries.run(id);
      if (entries.length === 0) {
        this.#deleteSession.run(id);
        return;
      }
      this.#insertSession.run(id, new Date().toISOString());
      entries.forEach((entry, sequence) => {
        this.#insertEntry.run(id, sequence, JSON.stringify(entry));
      });
    });
  }

  append(id, entry) {
    assertSessionId(id);
    this.#transaction(() => {
      if (this.#hasSession.get(id) === undefined) {
        throw new Error(`No session ${id} in this store`);
      }
      const { seq } = this.#nextSequence.get(id);
      this.#insertEntry.run(id, seq, JSON.stringify(entry));
    });
  }

  list() {
    return this.#selectSessions.all().map((row) => row.id);
  }

  close() {
    if (!this.#closed) {
      this.#closed = true;
      this.#db.close();
    }
  }

  #transaction(work) {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.#db.exec("COMMIT");
    } catch (error) {
      try {
        this.#db.exec("ROLLBACK");
      } catch {
        // SQLite may already have rolled the transaction back.
      }
      throw error;
    }
  }
}

export { SqliteSessionStore };
