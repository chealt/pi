import { describe, expect, test } from "bun:test";
import { DurableObjectSessionStore } from "../src/store.js";
import { durableObjectContext } from "./fakes.js";

const header = { type: "session", id: "s1", cwd: "/workspace" };
const entry = (id) => ({ type: "message", id });

describe("DurableObjectSessionStore", () => {
  test("reads, appends and lists sessions", () => {
    const store = new DurableObjectSessionStore(durableObjectContext().storage);
    expect(store.read("s1")).toBeUndefined();
    store.write("s1", [header]);
    store.append("s1", entry("a"));
    store.append("s1", entry("b"));
    store.write("s2", [{ ...header, id: "s2" }]);
    expect(store.read("s1")).toEqual([header, entry("a"), entry("b")]);
    expect(store.list()).toEqual(["s1", "s2"]);
  });

  test("keeps sessions in the object's storage across instances", () => {
    const ctx = durableObjectContext();
    new DurableObjectSessionStore(ctx.storage).write("s1", [header, entry("a")]);
    const reopened = new DurableObjectSessionStore(durableObjectContext({ sql: ctx.sql }).storage);
    expect(reopened.read("s1")).toEqual([header, entry("a")]);
  });

  test("replaces a session, and deletes one written with no entries", () => {
    const store = new DurableObjectSessionStore(durableObjectContext().storage);
    store.write("s1", [header, entry("a"), entry("b")]);
    store.write("s1", [header, entry("c")]);
    expect(store.read("s1")).toEqual([header, entry("c")]);
    store.write("s1", []);
    expect(store.read("s1")).toBeUndefined();
    expect(store.list()).toEqual([]);
  });

  test("rejects appending to a session it does not have", () => {
    const store = new DurableObjectSessionStore(durableObjectContext().storage);
    expect(() => store.append("s1", entry("a"))).toThrow("No session s1");
    expect(store.list()).toEqual([]);
  });

  test("rolls back a write that fails", () => {
    const store = new DurableObjectSessionStore(durableObjectContext().storage);
    store.write("s1", [header, entry("a")]);
    const circular = {};
    circular.self = circular;
    expect(() => store.write("s1", [header, circular])).toThrow();
    expect(store.read("s1")).toEqual([header, entry("a")]);
  });

  test("rejects a corrupt entry", () => {
    const ctx = durableObjectContext();
    const store = new DurableObjectSessionStore(ctx.storage);
    store.write("s1", [header]);
    ctx.sql.exec("INSERT INTO harness_entries (session_id, seq, entry) VALUES ('s1', 1, '{')");
    expect(() => store.read("s1")).toThrow("corrupt entry at sequence 1");
  });

  test("rejects an invalid id and storage without SQLite", () => {
    const store = new DurableObjectSessionStore(durableObjectContext().storage);
    expect(() => store.read("../x")).toThrow("Invalid session id");
    expect(() => new DurableObjectSessionStore({})).toThrow("SQLite-backed");
  });
});
