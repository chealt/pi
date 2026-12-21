import { describe, expect, test } from "bun:test";
import {
  MemorySessionStore,
  SESSION_ARTIFACT_EVENTS_ENTRY,
  appendArtifactEvents,
  artifactEventsFromEntries,
  newArtifactEvents,
} from "../index.js";

const event = (toolCallId, action, ref) => ({ kind: "pr", action, ref, toolCallId });

describe("artifact events", () => {
  test("appends only new events, once", () => {
    const store = new MemorySessionStore();
    store.write("s", [
      { type: "session", id: "s" },
      { type: "message", id: "m1", parentId: null },
    ]);
    expect(
      appendArtifactEvents(store, "s", [
        event("c1", "created", "o/r#1"),
        event("c1", "created", "o/r#1"),
      ])
    ).toEqual([event("c1", "created", "o/r#1")]);
    expect(
      appendArtifactEvents(store, "s", [
        event("c1", "created", "o/r#1"),
        event("c2", "merged", "o/r#1"),
      ])
    ).toEqual([event("c2", "merged", "o/r#1")]);
    expect(appendArtifactEvents(store, "s", [event("c2", "merged", "o/r#1")])).toEqual([]);
    const entries = store.read("s");
    expect(
      entries.filter((entry) => entry.customType === SESSION_ARTIFACT_EVENTS_ENTRY)
    ).toHaveLength(2);
    expect(entries.at(-2).parentId).toBe("m1");
    expect(artifactEventsFromEntries(entries)).toEqual([
      event("c1", "created", "o/r#1"),
      event("c2", "merged", "o/r#1"),
    ]);
    expect(() => appendArtifactEvents(store, "missing", [])).toThrow("No session missing");
  });

  test("ignores malformed events and other entries", () => {
    const entries = [
      {
        type: "custom",
        customType: SESSION_ARTIFACT_EVENTS_ENTRY,
        data: { events: [{ kind: "pr" }, null] },
      },
      { type: "custom", customType: "other", data: { events: [event("c", "created", "x")] } },
      { type: "custom", customType: SESSION_ARTIFACT_EVENTS_ENTRY },
    ];
    expect(artifactEventsFromEntries(entries)).toEqual([]);
    expect(artifactEventsFromEntries()).toEqual([]);
    expect(newArtifactEvents(entries, [{ kind: "pr" }, event("c", "created", "x")])).toEqual([
      event("c", "created", "x"),
    ]);
  });
});
