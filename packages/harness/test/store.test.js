import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonlSessionStore, MemorySessionStore, assertSessionId } from "../src/store.js";

const header = (id) => ({
  type: "session",
  version: 3,
  id,
  timestamp: "2026-01-01T00:00:00.000Z",
  cwd: "/tmp/project",
});

const userEntry = (id, text) => ({
  type: "message",
  id,
  parentId: null,
  timestamp: "2026-01-01T00:00:01.000Z",
  message: {
    role: "user",
    content: [{ type: "text", text }],
    timestamp: 1767225601000,
  },
});

const temporaryStore = () => {
  const directory = mkdtempSync(join(tmpdir(), "harness-store-"));
  return {
    directory,
    store: new JsonlSessionStore(directory),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
};

describe("MemorySessionStore", () => {
  test("reads, appends and lists sessions", () => {
    const store = new MemorySessionStore();
    store.write("session-1", [header("session-1")]);
    store.append("session-1", userEntry("entry-1", "hello"));

    expect(store.read("session-1")).toHaveLength(2);
    expect(store.read("session-1")[1].message.content[0].text).toBe("hello");
    expect(store.list()).toEqual(["session-1"]);
    expect(store.read("missing")).toBeUndefined();
  });

  test("rejects appending to a session it does not have", () => {
    const store = new MemorySessionStore();
    expect(() => store.append("missing", userEntry("entry-1", "hello"))).toThrow(
      "No session missing"
    );
  });
});

describe("JsonlSessionStore", () => {
  test("writes a session and reads it back", () => {
    const { store, cleanup } = temporaryStore();
    try {
      store.write("session-1", [header("session-1"), userEntry("entry-1", "hello")]);

      expect(store.read("session-1")).toHaveLength(2);
      expect(store.list()).toEqual(["session-1"]);
    } finally {
      cleanup();
    }
  });

  test("appends one entry per line", () => {
    const { store, cleanup } = temporaryStore();
    try {
      store.write("session-1", [header("session-1")]);
      store.append("session-1", userEntry("entry-1", "hello"));
      store.append("session-1", userEntry("entry-2", "again"));

      expect(store.read("session-1").map((entry) => entry.id)).toEqual([
        "session-1",
        "entry-1",
        "entry-2",
      ]);
    } finally {
      cleanup();
    }
  });

  test("ignores a torn last line and keeps the entries before it", () => {
    const { store, directory, cleanup } = temporaryStore();
    try {
      store.write("session-1", [header("session-1")]);
      appendFileSync(join(directory, "session-1.jsonl"), '{"type":"message","id":"tor');

      const entries = store.read("session-1");
      expect(entries).toHaveLength(1);
      expect(entries[0].type).toBe("session");
    } finally {
      cleanup();
    }
  });

  test("fails when a corrupt line is not the last one", () => {
    const { store, directory, cleanup } = temporaryStore();
    try {
      store.write("session-1", [header("session-1")]);
      appendFileSync(join(directory, "session-1.jsonl"), 'not json\n{"type":"message"}\n');

      expect(() => store.read("session-1")).toThrow("corrupt at line 2");
    } finally {
      cleanup();
    }
  });

  test("replaces a session without leaving a temporary file", () => {
    const { store, directory, cleanup } = temporaryStore();
    try {
      store.write("session-1", [header("session-1")]);
      store.write("session-1", [header("session-1"), userEntry("entry-1", "hello")]);

      expect(store.read("session-1")).toHaveLength(2);
      expect(readdirSync(directory).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test("returns undefined for a missing or empty session", () => {
    const { store, directory, cleanup } = temporaryStore();
    try {
      expect(store.read("missing")).toBeUndefined();
      writeFileSync(join(directory, "session-1.jsonl"), "");
      expect(store.read("session-1")).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("rejects an id that could escape the directory", () => {
    const store = new JsonlSessionStore("/tmp/harness-store");
    expect(() => store.read("../outside")).toThrow("Invalid session id");
    expect(() => assertSessionId("session/one")).toThrow("Invalid session id");
  });
});
