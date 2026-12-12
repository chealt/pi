import { describe, expect, test } from "bun:test";
import { DurableSessionManager } from "../src/durable-session-manager.js";
import { MemorySessionStore } from "@chealt/harness-store/interface";

const cwd = "/tmp/harness-project";

const userMessage = (text) => ({
  role: "user",
  content: [{ type: "text", text }],
  timestamp: Date.now(),
});

describe("DurableSessionManager", () => {
  test("commits the session header before the first message", () => {
    const store = new MemorySessionStore();
    const manager = new DurableSessionManager({ cwd, store });

    const entries = store.read(manager.getSessionId());
    expect(entries).toHaveLength(1);
    expect(entries[0].type).toBe("session");
    expect(entries[0].id).toBe(manager.getSessionId());
  });

  test("commits every appended entry", () => {
    const store = new MemorySessionStore();
    const manager = new DurableSessionManager({ cwd, store });

    manager.appendMessage(userMessage("hello"));

    const entries = store.read(manager.getSessionId());
    expect(entries).toHaveLength(2);
    expect(entries[1].message.content[0].text).toBe("hello");
    expect(manager.isPersisted()).toBe(true);
  });

  test("reopens the same session and leaf from the store", () => {
    const store = new MemorySessionStore();
    const manager = new DurableSessionManager({ cwd, store });
    manager.appendMessage(userMessage("hello"));
    const sessionId = manager.getSessionId();

    const reopened = new DurableSessionManager({ cwd, store, sessionId });

    expect(reopened.getSessionId()).toBe(sessionId);
    expect(reopened.getEntries()).toHaveLength(1);
    expect(reopened.getLeafId()).toBe(manager.getLeafId());
  });

  test("continues appending after a reopen", () => {
    const store = new MemorySessionStore();
    const manager = new DurableSessionManager({ cwd, store });
    manager.appendMessage(userMessage("hello"));
    const sessionId = manager.getSessionId();

    const reopened = new DurableSessionManager({ cwd, store, sessionId });
    reopened.appendMessage(userMessage("again"));

    expect(store.read(sessionId)).toHaveLength(3);
  });

  test("refuses to switch or create session files", () => {
    const manager = new DurableSessionManager({
      cwd,
      store: new MemorySessionStore(),
    });

    expect(() => manager.newSession()).toThrow("one session");
    expect(() => manager.setSessionFile("/tmp/session.jsonl")).toThrow("session files");
    expect(() => manager.createBranchedSession("entry")).toThrow("session files");
  });
});

describe("DurableSessionManager entries", () => {
  test("seeds the store from supplied entries", () => {
    const store = new MemorySessionStore();
    const source = new DurableSessionManager({ cwd, store: new MemorySessionStore() });
    source.appendMessage(userMessage("hello"));
    const sessionId = source.getSessionId();
    const entries = [source.getHeader(), ...source.getEntries()];

    const manager = new DurableSessionManager({ cwd, store, sessionId, entries });
    manager.appendMessage(userMessage("again"));

    expect(store.read(manager.getSessionId())).toHaveLength(3);
  });

  test("rejects a store whose header id does not match", () => {
    const store = new MemorySessionStore();
    store.write("session-a", [
      { type: "session", version: 3, id: "session-b", timestamp: "2026-01-01T00:00:00.000Z", cwd },
    ]);

    expect(() => new DurableSessionManager({ cwd, store, sessionId: "session-a" })).toThrow(
      "corrupt"
    );
  });
});
