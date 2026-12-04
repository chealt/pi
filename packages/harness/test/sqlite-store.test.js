import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteSessionStore } from "../src/sqlite-store.js";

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
  const directory = mkdtempSync(join(tmpdir(), "harness-sqlite-"));
  const path = join(directory, "harness.sqlite");
  return {
    path,
    store: new SqliteSessionStore(path),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
};

describe("SqliteSessionStore", () => {
  test("reads, appends and lists sessions", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      store.write("session-1", [header("session-1")]);
      store.append("session-1", userEntry("entry-1", "hello"));

      expect(store.read("session-1")).toHaveLength(2);
      expect(store.read("session-1")[1].message.content[0].text).toBe("hello");
      expect(store.list()).toEqual(["session-1"]);
      expect(store.read("missing")).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test("reopens a database file", () => {
    const { path, store, cleanup } = temporaryStore();
    try {
      store.write("session-1", [header("session-1"), userEntry("entry-1", "hello")]);
      store.close();

      const reopened = new SqliteSessionStore(path);
      try {
        expect(reopened.read("session-1")).toHaveLength(2);
        expect(reopened.list()).toEqual(["session-1"]);
      } finally {
        reopened.close();
      }
    } finally {
      cleanup();
    }
  });

  test("replaces a session", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      store.write("session-1", [header("session-1")]);
      store.write("session-1", [header("session-1"), userEntry("entry-1", "hello")]);

      expect(store.read("session-1")).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  test("deletes a session written with no entries", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      store.write("session-1", [header("session-1")]);
      store.write("session-1", []);

      expect(store.read("session-1")).toBeUndefined();
      expect(store.list()).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("rejects appending to a session it does not have", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      expect(() => store.append("missing", userEntry("entry-1", "hello"))).toThrow(
        "No session missing"
      );
    } finally {
      store.close();
    }
  });

  test("rejects a corrupt entry", () => {
    const { path, store, cleanup } = temporaryStore();
    try {
      store.write("session-1", [header("session-1")]);
      const database = new DatabaseSync(path);
      database
        .prepare("INSERT INTO entries (session_id, seq, entry) VALUES (?, ?, ?)")
        .run("session-1", 1, "not json");
      database.close();

      expect(() => store.read("session-1")).toThrow("corrupt entry at sequence 1");
    } finally {
      store.close();
      cleanup();
    }
  });

  test("rejects an id that could escape a query", () => {
    const store = new SqliteSessionStore(":memory:");
    try {
      expect(() => store.read("../outside")).toThrow("Invalid session id");
    } finally {
      store.close();
    }
  });
});
