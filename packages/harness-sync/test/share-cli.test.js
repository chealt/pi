import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySessionStore } from "@chealt/harness-store/interface";
import { saveSyncCredentials } from "../index.js";
import { resolveEncryptedSyncClient } from "../signal.js";
import { createMemorySyncServer } from "../src/memory-server.js";
import { runShareCommand, validShareCommand } from "../src/share-cli.js";

const URL_BASE = "https://sync.test";
const TOKEN = "secret";
const SESSION = "0198f3c2-aaaa-7bbb-8ccc-000000000021";

/** `expect(promise).rejects` never settles for libsignal's promises under bun test. */
const rejection = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection");
};

const entries = () => [
  { type: "session", id: SESSION, cwd: "/home/me/project", version: 3 },
  {
    type: "message",
    id: "m1",
    parentId: null,
    message: { role: "user", content: [{ type: "text", text: "hello" }] },
  },
];

const setup = () => {
  const server = createMemorySyncServer({ token: TOKEN });
  const fetch = (url, init) => server.fetch(new Request(url, init));
  const dirs = [];
  const user = async (userId) => {
    const agentDir = mkdtempSync(join(tmpdir(), `share-cli-${userId}-`));
    dirs.push(agentDir);
    saveSyncCredentials(agentDir, { url: URL_BASE, token: TOKEN, userId, deviceId: 1 });
    const options = { agentDir, env: {}, fetch };
    const client = resolveEncryptedSyncClient({ ...options, encrypt: true });
    await client.publish();
    return {
      client,
      run: (positionals, extra = {}) => runShareCommand(positionals, { ...options, ...extra }),
    };
  };
  const cleanup = () => {
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  return { server, user, cleanup };
};

describe("validShareCommand", () => {
  test("accepts the share commands", () => {
    expect(validShareCommand(["share", SESSION, "bob"])).toBe(true);
    expect(validShareCommand(["share", SESSION], { group: "team" })).toBe(true);
    expect(validShareCommand(["unshare", SESSION, "bob"])).toBe(true);
    expect(validShareCommand(["group", "create", "team"])).toBe(true);
    expect(validShareCommand(["group", "create", "team", "bob", "carol"])).toBe(true);
    expect(validShareCommand(["group", "add", "team", "bob"])).toBe(true);
    expect(validShareCommand(["group", "remove", "team", "bob"])).toBe(true);
    expect(validShareCommand(["group", "members", "team"])).toBe(true);
  });

  test("rejects missing or extra arguments", () => {
    expect(validShareCommand(["share", SESSION])).toBe(false);
    expect(validShareCommand(["share", SESSION, "bob"], { group: "team" })).toBe(false);
    expect(validShareCommand(["unshare", SESSION], { group: "team" })).toBe(false);
    expect(validShareCommand(["group"])).toBe(false);
    expect(validShareCommand(["group", "create"])).toBe(false);
    expect(validShareCommand(["group", "add", "team"])).toBe(false);
    expect(validShareCommand(["group", "remove", "team", "bob", "carol"])).toBe(false);
    expect(validShareCommand(["group", "rename", "team", "x"])).toBe(false);
    expect(validShareCommand(["push"])).toBe(false);
  });
});

describe("runShareCommand", () => {
  test("share and unshare a session with a user", async () => {
    const { user, cleanup } = setup();
    try {
      const [alice, bob] = [await user("alice"), await user("bob")];
      await alice.client.push(SESSION, entries());

      expect(await alice.run(["share", SESSION, "bob"])).toEqual([
        `${SESSION}: shared with bob (1 devices)`,
      ]);
      await bob.client.openShared(SESSION);
      const pulled = new MemorySessionStore();
      await bob.client.pull(SESSION, pulled);
      expect(pulled.read(SESSION)).toEqual(entries());

      expect(await alice.run(["unshare", SESSION, "bob"])).toEqual([
        `${SESSION}: unshared from bob (1 devices)`,
      ]);
    } finally {
      cleanup();
    }
  });

  test("group create, add, share, remove and members", async () => {
    const { user, cleanup } = setup();
    try {
      const alice = await user("alice");
      await user("bob");
      await user("carol");
      await alice.client.push(SESSION, entries());

      expect(await alice.run(["group", "create", "team", "bob"])).toEqual([
        "team: created with 1 members",
      ]);
      expect(await alice.run(["share", SESSION], { group: "team" })).toEqual([
        `${SESSION}: shared with group team`,
      ]);
      expect(await alice.run(["group", "add", "team", "carol"])).toEqual([
        "team: 2 members (bob, carol)",
      ]);
      expect(await alice.run(["group", "members", "team"])).toEqual(["bob", "carol"]);
      expect(await alice.run(["group", "remove", "team", "bob"])).toEqual([
        "team: removed bob; 1 members left, sender key rotated",
      ]);
      expect(await alice.run(["group", "members", "team"])).toEqual(["carol"]);
    } finally {
      cleanup();
    }
  });

  test("fails without sign-in, for unknown groups and recipients without devices", async () => {
    const { user, cleanup } = setup();
    try {
      const dir = mkdtempSync(join(tmpdir(), "share-cli-none-"));
      try {
        const error = await rejection(
          runShareCommand(["share", SESSION, "bob"], { agentDir: dir, env: {} })
        );
        expect(error.message).toMatch(/login/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }

      const alice = await user("alice");
      await alice.client.push(SESSION, entries());
      expect((await rejection(alice.run(["group", "add", "nope", "bob"]))).message).toMatch(
        /Unknown group/
      );
      expect((await rejection(alice.run(["share", SESSION, "nobody"]))).message).toMatch(
        /no devices/
      );
    } finally {
      cleanup();
    }
  });
});
