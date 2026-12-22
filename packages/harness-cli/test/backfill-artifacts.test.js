import {
  JsonlSessionStore,
  artifactEventsFromEntries,
  artifactsFromEntries,
} from "@chealt/harness-store";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemorySyncServer, createSyncClient } from "@chealt/harness-sync";
import { BACKFILL_VERSION, MARKER_PATH, backfillArtifacts } from "../src/backfill-artifacts.js";
import { createHarnessSync } from "../src/sync.js";

const header = (id) => ({
  type: "session",
  version: 3,
  id,
  timestamp: "2026-12-01T00:00:00.000Z",
  cwd: "/project",
});

const message = (id, parentId, body) => ({
  type: "message",
  id,
  parentId,
  timestamp: "2026-12-01T00:00:00.000Z",
  message: body,
});

// A session from before artifacts were recorded: a bash call that committed
// and pushed, and one that opened a pull request.
const oldSession = (id) => [
  header(id),
  message("u1", null, { role: "user", content: "ship it", timestamp: 1 }),
  message("a1", "u1", {
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: "c1",
        name: "bash",
        arguments: { command: "git commit -am fix && git push" },
      },
    ],
    timestamp: 2,
  }),
  message("r1", "a1", {
    role: "toolResult",
    toolCallId: "c1",
    toolName: "bash",
    content: [
      {
        type: "text",
        text: "[main abc1234] fix\nTo github.com:chealt/pi.git\n   1111111..abc1234  main -> main",
      },
    ],
    isError: false,
    timestamp: 3,
  }),
  message("a2", "r1", {
    role: "assistant",
    content: [{ type: "toolCall", id: "c2", name: "bash", arguments: { command: "gh pr create" } }],
    timestamp: 4,
  }),
  message("r2", "a2", {
    role: "toolResult",
    toolCallId: "c2",
    toolName: "bash",
    content: [{ type: "text", text: "https://github.com/chealt/pi/pull/42" }],
    isError: false,
    timestamp: 5,
  }),
];

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "backfill-"));
  const store = new JsonlSessionStore(join(dir, "sessions"));
  return {
    dir,
    agentDir: join(dir, "agent"),
    store,
    cleanup: () => rmSync(dir, { recursive: true }),
  };
};

describe("backfillArtifacts", () => {
  test("records the artifacts of old sessions once", () => {
    const { agentDir, store, cleanup } = setup();
    try {
      store.write("old", oldSession("old"));
      store.write("plain", [header("plain")]);
      // Every session, so their metadata is pushed again (#403).
      const cwds = [];
      const resolverFor = (cwd) => {
        cwds.push(cwd);
        return (sha) => sha.padEnd(40, "0");
      };
      expect(backfillArtifacts({ store, agentDir, resolverFor }).toSorted()).toEqual([
        "old",
        "plain",
      ]);
      expect(cwds).toContain("/project");
      const artifacts = artifactsFromEntries(store.read("old"));
      expect(artifacts.commits.map(({ ref }) => ref)).toEqual(["abc1234"]);
      expect(artifacts.commits[0].repo).toBe("chealt/pi");
      expect(artifacts.commits[0].url).toBe(
        `https://github.com/chealt/pi/commit/${"abc1234".padEnd(40, "0")}`
      );
      expect(artifacts.prs.map(({ ref }) => ref)).toEqual(["chealt/pi#42"]);
      expect(
        artifactEventsFromEntries(store.read("old")).map((event) => [
          event.toolCallId,
          event.kind,
          event.action,
          event.ref,
        ])
      ).toEqual([
        ["c1", "commit", "created", "abc1234"],
        ["c1", "branch", "pushed", "main"],
        ["c2", "pr", "created", "chealt/pi#42"],
      ]);
      expect(store.read("plain")).toHaveLength(1);
      expect(JSON.parse(readFileSync(join(agentDir, MARKER_PATH), "utf8")).version).toBe(
        BACKFILL_VERSION
      );

      // Done on this machine: a later start doesn't scan again.
      store.write("later", oldSession("later"));
      expect(backfillArtifacts({ store, agentDir })).toEqual([]);
      expect(artifactsFromEntries(store.read("later")).commits).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test("adds nothing a session already recorded, and runs again for a newer version", () => {
    const { agentDir, store, cleanup } = setup();
    try {
      store.write("old", oldSession("old"));
      backfillArtifacts({ store, agentDir });
      const length = store.read("old").length;
      writeFileSync(join(agentDir, MARKER_PATH), JSON.stringify({ version: 0 }));
      expect(backfillArtifacts({ store, agentDir })).toEqual(["old"]);
      expect(store.read("old")).toHaveLength(length);
    } finally {
      cleanup();
    }
  });

  test("adds the events of sessions a version 1 backfill recorded artifacts for", () => {
    const { agentDir, store, cleanup } = setup();
    try {
      store.write("old", oldSession("old"));
      backfillArtifacts({ store, agentDir });
      const events = store
        .read("old")
        .filter((entry) => entry.customType !== "session_artifact_events");
      store.write("old", events);
      writeFileSync(join(agentDir, MARKER_PATH), JSON.stringify({ version: 1 }));
      expect(backfillArtifacts({ store, agentDir })).toEqual(["old"]);
      expect(artifactEventsFromEntries(store.read("old"))).toHaveLength(3);
    } finally {
      cleanup();
    }
  });

  test("reports a store or marker it cannot use, without failing the start", () => {
    const { dir, agentDir, store, cleanup } = setup();
    try {
      const logs = [];
      const logger = { log: (line) => logs.push(line) };
      const broken = {
        list: () => {
          throw new Error("broken store");
        },
      };
      expect(backfillArtifacts({ store: broken, agentDir, logger })).toEqual([]);
      expect(logs.at(-1)).toContain("broken store");

      store.write("old", oldSession("old"));
      const markerFile = join(dir, "not-a-directory");
      writeFileSync(markerFile, "");
      expect(backfillArtifacts({ store, agentDir: markerFile, logger })).toEqual(["old"]);
      expect(logs.at(-1)).toContain("marker");
    } finally {
      cleanup();
    }
  });
});

describe("pushExisting", () => {
  test("pushes only the sessions the server already has", async () => {
    const { agentDir, store, cleanup } = setup();
    try {
      const server = createMemorySyncServer({ token: "secret" });
      const client = createSyncClient({
        url: "https://sync.test",
        token: "secret",
        origin: { runtime: "local", host: "test" },
        fetch: (url, init) => server.fetch(new Request(url, init)),
      });
      store.write("synced", oldSession("synced"));
      store.write("local", oldSession("local"));
      await client.push("synced", store.read("synced"));
      expect((await client.status("synced")).metadata.artifacts).toBeUndefined();

      const read = backfillArtifacts({ store, agentDir });
      const sync = createHarnessSync({ agentDir, store, client, enabled: true });
      expect(await sync.pushExisting(read, { ended: true })).toEqual(["synced"]);
      const { metadata } = await client.status("synced");
      expect(metadata.artifacts.prs[0].ref).toBe("chealt/pi#42");
      // An old session is not running here, so it stays idle.
      expect(metadata.status).toBe("idle");
      expect(await client.status("local")).toBeUndefined();
    } finally {
      cleanup();
    }
  });
});

describe("metadata of sessions synced before #401", () => {
  test("gets toolCalls and artifactEvents on the upgrade start, once", async () => {
    const { agentDir, store, cleanup } = setup();
    try {
      const server = createMemorySyncServer({ token: "secret" });
      const client = createSyncClient({
        url: "https://sync.test",
        token: "secret",
        origin: { runtime: "local", host: "test" },
        fetch: (url, init) => server.fetch(new Request(url, init)),
      });
      // Synced, and backfilled by version 2, with metadata from before #401.
      store.write("synced", oldSession("synced"));
      backfillArtifacts({ store, agentDir });
      await server.fetch(
        new Request("https://sync.test/v1/sync/sessions/synced/entries", {
          method: "POST",
          headers: { authorization: "Bearer secret", "content-type": "application/json" },
          body: JSON.stringify({
            from: 0,
            entries: store.read("synced"),
            metadata: { cwd: "/project", status: "idle" },
          }),
        })
      );
      expect((await client.status("synced")).metadata.toolCalls).toBeUndefined();
      writeFileSync(join(agentDir, MARKER_PATH), JSON.stringify({ version: 2 }));

      const sync = createHarnessSync({ agentDir, store, client, enabled: true });
      const ids = backfillArtifacts({ store, agentDir });
      expect(await sync.pushExisting(ids, { ended: true })).toEqual(["synced"]);
      const { metadata } = await client.status("synced");
      expect(metadata.toolCalls.map(({ toolCallId }) => toolCallId)).toEqual(["c1", "c2"]);
      expect(metadata.artifactEvents).toHaveLength(3);

      // A second start pushes nothing.
      expect(await sync.pushExisting(backfillArtifacts({ store, agentDir }))).toEqual([]);
    } finally {
      cleanup();
    }
  });
});
