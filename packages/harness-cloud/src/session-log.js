import { sameEntry } from "@chealt/harness-sync/protocol";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS entries (
    seq INTEGER PRIMARY KEY,
    type TEXT,
    entry_id TEXT,
    body TEXT NOT NULL
  )`,
  "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
];

const DEFAULT_PAGE_SIZE = 500;

/** A rejected push, mapped to the protocol's `409` answers. */
class PushError extends Error {
  constructor(code, sequence) {
    super(code === "gap" ? "gap" : "diverging entry");
    this.code = code;
    this.sequence = sequence;
  }
}

/**
 * One session's append-only log on a Durable Object's SQLite storage
 * (`ctx.storage.sql`). It implements the sync protocol from
 * `@chealt/harness-sync` the way `createMemorySyncServer` does: the header at
 * sequence 0, replays are no-ops, a different entry at a known sequence is a
 * conflict and a push past the end is a gap.
 */
class SessionLog {
  #sql;
  #pageSize;

  constructor(sql, { pageSize = DEFAULT_PAGE_SIZE } = {}) {
    this.#sql = sql;
    this.#pageSize = pageSize;
    for (const statement of SCHEMA) {
      sql.exec(statement);
    }
  }

  get sequence() {
    return this.#sql.exec("SELECT COUNT(*) AS n FROM entries").one().n;
  }

  get metadata() {
    const row = this.#sql.exec("SELECT value FROM meta WHERE key = 'metadata'").toArray()[0];
    return row === undefined ? undefined : JSON.parse(row.value);
  }

  /** When the log was last pushed to (ms since the epoch), if recorded. */
  get pushedAt() {
    const row = this.#sql.exec("SELECT value FROM meta WHERE key = 'pushed_at'").toArray()[0];
    return row === undefined ? undefined : Number(row.value);
  }

  #entry(seq) {
    const row = this.#sql.exec("SELECT body FROM entries WHERE seq = ?", seq).toArray()[0];
    return row === undefined ? undefined : JSON.parse(row.body);
  }

  /** `{ sequence, lastEntryId, metadata }`, or `undefined` for a new session. */
  status() {
    const { sequence } = this;
    if (sequence === 0) {
      return undefined;
    }
    return { sequence, lastEntryId: this.#entry(sequence - 1)?.id, metadata: this.metadata };
  }

  /** The entries from sequence `from`, at most a page. */
  page(from = 0, limit = this.#pageSize) {
    const entries = this.#sql
      .exec(
        "SELECT body FROM entries WHERE seq >= ? ORDER BY seq LIMIT ?",
        from,
        Math.min(limit, this.#pageSize)
      )
      .toArray()
      .map((row) => JSON.parse(row.body));
    return { from, entries, sequence: this.sequence, metadata: this.metadata };
  }

  /** Every entry, for the read API. */
  all() {
    return this.#sql
      .exec("SELECT body FROM entries ORDER BY seq")
      .toArray()
      .map((row) => JSON.parse(row.body));
  }

  /**
   * Append the entries the log does not have yet. Returns the new sequence
   * and the appended entries with their sequences. Throws a `PushError`.
   */
  push(from, entries, metadata, pushedAt = Date.now()) {
    const sequence = this.sequence;
    if (from > sequence) {
      throw new PushError("gap", sequence);
    }
    const overlap = Math.min(entries.length, sequence - from);
    for (let i = 0; i < overlap; i += 1) {
      if (!sameEntry(this.#entry(from + i), entries[i])) {
        throw new PushError("conflict", from + i);
      }
    }
    const appended = entries.slice(Math.max(0, overlap)).map((entry, i) => {
      const seq = sequence + i;
      this.#sql.exec(
        "INSERT INTO entries (seq, type, entry_id, body) VALUES (?, ?, ?, ?)",
        seq,
        entry?.type ?? null,
        entry?.id ?? null,
        JSON.stringify(entry)
      );
      return { sequence: seq, entry };
    });
    if (metadata !== undefined) {
      this.#sql.exec(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('metadata', ?)",
        JSON.stringify(metadata)
      );
    }
    this.#sql.exec(
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('pushed_at', ?)",
      String(pushedAt)
    );
    return { sequence: sequence + appended.length, appended };
  }
}

export { PushError, SessionLog };
