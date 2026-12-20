import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  JsonlSessionStore,
  MemorySessionStore,
  SESSION_ARTIFACTS_ENTRY,
  SqliteSessionStore,
  appendArtifacts,
  mergeArtifacts,
  readArtifacts,
  sessionArtifacts,
} from "../index.js";

const header = (id) => ({
  type: "session",
  version: 3,
  id,
  timestamp: "2026-01-01T00:00:00.000Z",
  cwd: "/tmp/project",
});

const pr = (number) => ({ url: `https://github.com/chealt/pi/pull/${number}`, number });

describe("mergeArtifacts", () => {
  test("treats missing sets and kinds as empty", () => {
    expect(mergeArtifacts()).toEqual({ commits: [], issues: [], prs: [] });
    expect(mergeArtifacts(undefined, null, { commits: ["abc"] })).toEqual({
      commits: ["abc"],
      issues: [],
      prs: [],
    });
  });

  test("deduplicates strings and objects by url, keeping the first", () => {
    const merged = mergeArtifacts(
      { commits: ["abc", "def"], prs: [pr(1)] },
      { commits: ["abc"], prs: [{ ...pr(1), title: "later" }, pr(2)], issues: ["#3", "#3"] }
    );
    expect(merged).toEqual({ commits: ["abc", "def"], issues: ["#3"], prs: [pr(1), pr(2)] });
  });

  test("drops values that are not artifacts", () => {
    expect(mergeArtifacts({ commits: ["", null, 4, ["x"], "abc"], issues: "nope" })).toEqual({
      commits: ["abc"],
      issues: [],
      prs: [],
    });
  });
});

describe("sessionArtifacts", () => {
  test("reads metadata without the field as no artifacts", () => {
    expect(sessionArtifacts({ cwd: "/tmp", status: "idle" })).toEqual({
      commits: [],
      issues: [],
      prs: [],
    });
    expect(sessionArtifacts(undefined)).toEqual({ commits: [], issues: [], prs: [] });
  });

  test("reads the field when present", () => {
    expect(sessionArtifacts({ artifacts: { prs: [pr(7)] } }).prs).toEqual([pr(7)]);
  });
});

const stores = {
  memory: () => ({ store: new MemorySessionStore(), cleanup: () => {} }),
  jsonl: () => {
    const directory = mkdtempSync(join(tmpdir(), "harness-artifacts-"));
    return {
      store: new JsonlSessionStore(directory),
      reopen: () => new JsonlSessionStore(directory),
      cleanup: () => rmSync(directory, { recursive: true, force: true }),
    };
  },
  sqlite: () => {
    const directory = mkdtempSync(join(tmpdir(), "harness-artifacts-"));
    const path = join(directory, "sessions.db");
    const opened = [];
    const open = () => {
      const store = new SqliteSessionStore(path);
      opened.push(store);
      return store;
    };
    return {
      store: open(),
      reopen: open,
      cleanup: () => {
        for (const store of opened) {
          store.close();
        }
        rmSync(directory, { recursive: true, force: true });
      },
    };
  },
};

for (const [name, create] of Object.entries(stores)) {
  describe(`artifacts in ${name} store`, () => {
    test("reads an old session without artifacts as none", () => {
      const { store, cleanup } = create();
      try {
        store.write("old", [header("old")]);
        expect(readArtifacts(store, "old")).toEqual({ commits: [], issues: [], prs: [] });
        expect(readArtifacts(store, "missing")).toBeUndefined();
      } finally {
        cleanup();
      }
    });

    test("appends only new artifacts and persists them", () => {
      const { store, reopen, cleanup } = create();
      try {
        store.write("s", [header("s")]);
        appendArtifacts(store, "s", { commits: ["abc"], prs: [pr(1)] });
        const all = appendArtifacts(store, "s", { commits: ["abc", "def"], prs: [pr(1)] });
        expect(all).toEqual({ commits: ["abc", "def"], issues: [], prs: [pr(1)] });

        appendArtifacts(store, "s", { commits: ["def"] });
        const entries = store.read("s");
        const recorded = entries.filter((entry) => entry.customType === SESSION_ARTIFACTS_ENTRY);
        expect(recorded.map((entry) => entry.data.commits)).toEqual([["abc"], ["def"]]);

        const reread = reopen ? reopen() : store;
        expect(readArtifacts(reread, "s")).toEqual(all);
      } finally {
        cleanup();
      }
    });

    test("appends well-formed entries that continue the session", () => {
      const { store, cleanup } = create();
      try {
        store.write("s", [header("s")]);
        appendArtifacts(store, "s", { commits: ["abc"] });
        appendArtifacts(store, "s", { issues: ["#1"] });

        const [, first, second] = store.read("s");
        expect(first.id).toMatch(/^[0-9a-f]{8}$/);
        expect(first.parentId).toBeNull();
        expect(second.id).not.toBe(first.id);
        expect(second.parentId).toBe(first.id);
      } finally {
        cleanup();
      }
    });

    test("rejects a session it does not have", () => {
      const { store, cleanup } = create();
      try {
        expect(() => appendArtifacts(store, "missing", { commits: ["abc"] })).toThrow(
          "No session missing"
        );
      } finally {
        cleanup();
      }
    });
  });
}
