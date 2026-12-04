import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";

const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const assertSessionId = (id) => {
  if (typeof id !== "string" || !SESSION_ID_PATTERN.test(id)) {
    throw new Error(`Invalid session id: ${JSON.stringify(id)}`);
  }
};

const fsyncDirectory = (directory) => {
  let fd;
  try {
    fd = openSync(directory, "r");
    fsyncSync(fd);
  } catch {
    // Windows cannot open a directory; the rename is still atomic there.
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    }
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

/**
 * A directory of JSONL session files, one per session.
 *
 * Every append is written and fsynced before it returns, so an entry the
 * agent has already acted on is on disk. A torn last line, left by a crash
 * during an append, is ignored on read; the entries before it are kept. A
 * corrupt line anywhere else throws instead of silently dropping entries.
 * `write()` replaces a whole file atomically through a temporary file.
 */
class JsonlSessionStore {
  #directory;

  constructor(directory) {
    this.#directory = resolve(directory);
  }

  get directory() {
    return this.#directory;
  }

  read(id) {
    const path = this.#path(id);
    if (!existsSync(path)) {
      return undefined;
    }
    const lines = readFileSync(path, "utf8").split("\n");
    const entries = [];
    for (let index = 0; index < lines.length; index += 1) {
      if (lines[index].trim() === "") {
        continue;
      }
      try {
        entries.push(JSON.parse(lines[index]));
      } catch {
        const rest = lines.slice(index + 1).filter((line) => line.trim() !== "");
        if (rest.length > 0) {
          throw new Error(`Session ${id} is corrupt at line ${index + 1}`);
        }
        break;
      }
    }
    return entries.length === 0 ? undefined : entries;
  }

  write(id, entries) {
    const path = this.#path(id);
    mkdirSync(this.#directory, { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    const fd = openSync(temporary, "w");
    try {
      for (const entry of entries) {
        writeSync(fd, `${JSON.stringify(entry)}\n`);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
    fsyncDirectory(this.#directory);
  }

  append(id, entry) {
    const path = this.#path(id);
    mkdirSync(this.#directory, { recursive: true });
    const fd = openSync(path, "a");
    try {
      writeSync(fd, `${JSON.stringify(entry)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  list() {
    if (!existsSync(this.#directory)) {
      return [];
    }
    return readdirSync(this.#directory)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => name.slice(0, -".jsonl".length))
      .filter((id) => SESSION_ID_PATTERN.test(id))
      .sort();
  }

  close() {}

  #path(id) {
    assertSessionId(id);
    return join(this.#directory, `${id}.jsonl`);
  }
}

export { JsonlSessionStore, MemorySessionStore, assertSessionId };
