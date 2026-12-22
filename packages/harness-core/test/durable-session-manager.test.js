import { describe, expect, test } from "bun:test";
import { DurableSessionManager } from "../src/durable-session-manager.js";
import {
  MemorySessionStore,
  SESSION_ARTIFACTS_ENTRY,
  artifactEventsFromEntries,
  readArtifacts,
} from "@chealt/harness-store/interface";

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

describe("DurableSessionManager artifacts", () => {
  const bashCall = (id, command) => ({
    role: "assistant",
    content: [{ type: "toolCall", id, name: "bash", arguments: { command } }],
    timestamp: Date.now(),
  });
  const bashResult = (toolCallId, text) => ({
    role: "toolResult",
    toolCallId,
    toolName: "bash",
    content: [{ type: "text", text }],
    isError: false,
    timestamp: Date.now(),
  });

  test("records commits, issues and PRs from tool results in the stored metadata", () => {
    const store = new MemorySessionStore();
    const manager = new DurableSessionManager({ cwd, store });
    const sessionId = manager.getSessionId();

    manager.appendMessage(bashCall("c1", "git commit -m 'feat: x'"));
    manager.appendMessage(bashResult("c1", "[main abc1234] feat: x\n 1 file changed"));
    manager.appendMessage(bashCall("c2", "gh pr create --fill"));
    manager.appendMessage(bashResult("c2", "https://github.com/chealt/pi/pull/42\n"));
    manager.appendMessage(bashCall("c3", "gh issue create -t bug -b details"));
    manager.appendMessage(bashResult("c3", "https://github.com/chealt/pi/issues/7\n"));
    manager.appendMessage(bashCall("c4", "gh pr create --fill"));
    manager.appendMessage(bashResult("c4", "https://github.com/chealt/pi/pull/42\n"));

    const artifacts = readArtifacts(store, sessionId);
    expect(artifacts.commits.map((commit) => commit.ref)).toEqual(["abc1234"]);
    expect(artifacts.issues.map((issue) => issue.url)).toEqual([
      "https://github.com/chealt/pi/issues/7",
    ]);
    expect(artifacts.prs.map((pr) => pr.url)).toEqual(["https://github.com/chealt/pi/pull/42"]);
    const recorded = store
      .read(sessionId)
      .filter((entry) => entry.customType === SESSION_ARTIFACTS_ENTRY);
    expect(recorded).toHaveLength(3);
    expect(recorded.flatMap((entry) => Object.values(entry.data).flat())).toHaveLength(3);
    const events = artifactEventsFromEntries(store.read(sessionId));
    expect(events.map(({ toolCallId, action, ref }) => [toolCallId, action, ref])).toEqual([
      ["c1", "created", "abc1234"],
      ["c2", "created", "chealt/pi#42"],
      ["c3", "created", "chealt/pi#7"],
      ["c4", "created", "chealt/pi#42"],
    ]);
    expect(events[0].timestamp).toMatch(/^\d{4}-/);
    const reopened = new DurableSessionManager({ cwd, store, sessionId });
    expect(reopened.getLeafId()).toBe(manager.getLeafId());
  });

  test("records a pushed commit's link after recording the commit", () => {
    const store = new MemorySessionStore();
    const manager = new DurableSessionManager({
      cwd,
      store,
      resolveCommit: (sha) => sha.padEnd(40, "0"),
    });

    manager.appendMessage(bashCall("c1", "git commit -m x"));
    manager.appendMessage(bashResult("c1", "[main abc1234] x"));
    manager.appendMessage(bashCall("c2", "git push"));
    manager.appendMessage(
      bashResult("c2", "To github.com:chealt/pi.git\n * [new branch]      main -> main")
    );

    const artifacts = readArtifacts(store, manager.getSessionId());
    expect(artifacts.commits).toHaveLength(2);
    expect(artifacts.commits.at(-1).url).toBe(
      `https://github.com/chealt/pi/commit/${"abc1234".padEnd(40, "0")}`
    );
  });

  test("records nothing for tool results without artifacts", () => {
    const store = new MemorySessionStore();
    const manager = new DurableSessionManager({ cwd, store });

    manager.appendMessage(bashCall("c1", "ls"));
    manager.appendMessage(bashResult("c1", "README.md"));

    expect(readArtifacts(store, manager.getSessionId())).toEqual({
      commits: [],
      issues: [],
      prs: [],
    });
  });
});
