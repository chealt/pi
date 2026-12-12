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
import { SESSION_ID_PATTERN, assertSessionId } from "./session-store.js";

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

export { JsonlSessionStore };
