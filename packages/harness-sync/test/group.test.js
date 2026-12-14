import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSyncClient } from "../src/client.js";
import { generateDeviceKeys } from "../src/device-keys.js";
import { createGroupSharing } from "../src/group.js";
import { createMemorySyncServer } from "../src/memory-server.js";
import { createSignalDevice } from "../src/signal-session.js";

const TOKEN = "secret";
const GROUP = "team-1";
const FIRST = "0198f3c2-aaaa-7bbb-8ccc-000000000011";
const SECOND = "0198f3c2-aaaa-7bbb-8ccc-000000000012";

/** `expect(promise).rejects` never settles for libsignal's promises under bun test. */
const rejection = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection");
};

const setup = () => {
  const server = createMemorySyncServer({ token: TOKEN });
  const fetch = (url, init) => server.fetch(new Request(url, init));
  const dir = mkdtempSync(join(tmpdir(), "group-"));
  const keys = { [FIRST]: Buffer.alloc(32, 1), [SECOND]: Buffer.alloc(32, 2) };
  const user = async (userId, deviceId = 1) => {
    const client = createSyncClient({
      url: "https://sync.test",
      token: TOKEN,
      userId,
      origin: { runtime: "local", host: `${userId}-${deviceId}` },
      fetch,
    });
    const device = createSignalDevice({
      keys: generateDeviceKeys({ preKeyCount: 5 }),
      userId,
      deviceId,
      statePath: join(dir, `${userId}-${deviceId}-signal.json`),
    });
    await client.uploadPrekeys({ userId, ...device.publishedBundle() });
    return createGroupSharing({
      client,
      device,
      sessionKey: async (id) => keys[id],
      statePath: join(dir, `${userId}-${deviceId}-groups.json`),
    });
  };
  return { server, keys, user, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
};

describe("group sharing", () => {
  test("alice shares with a group of bob and carol: one ciphertext, both decrypt", async () => {
    const { server, keys, user, cleanup } = setup();
    try {
      const [alice, bob, carol] = await Promise.all(["alice", "bob", "carol"].map((u) => user(u)));
      expect(await alice.createGroup(GROUP, ["bob", "carol"])).toEqual({
        groupId: GROUP,
        members: ["bob", "carol"],
      });
      await alice.shareWithGroup(FIRST, GROUP);

      const stored = [...server.access.get(FIRST).values()];
      expect(stored).toHaveLength(1);
      expect(stored[0].groupId).toBe(GROUP);
      expect(stored[0].ciphertext).not.toContain(keys[FIRST].toString("base64"));

      for (const member of [bob, carol]) {
        const opened = await member.openGroupShared(FIRST, GROUP);
        expect(opened.key.equals(keys[FIRST])).toBe(true);
        expect(opened.from).toEqual({ userId: "alice", deviceId: "1" });
      }

      // Later snapshots reuse the sender key without new distribution messages.
      await alice.shareWithGroup(SECOND, GROUP);
      expect((await bob.openGroupShared(SECOND, GROUP)).key.equals(keys[SECOND])).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("a non-member cannot open the group entry", async () => {
    const { user, cleanup } = setup();
    try {
      const [alice, , mallory] = await Promise.all(["alice", "bob", "mallory"].map((u) => user(u)));
      await alice.createGroup(GROUP, ["bob"]);
      await alice.shareWithGroup(FIRST, GROUP);
      expect((await rejection(mallory.openGroupShared(FIRST, GROUP))).message).toContain(
        "no key was shared with this device"
      );
    } finally {
      cleanup();
    }
  });

  test("adding a member redistributes the sender key and earlier snapshots", async () => {
    const { keys, user, cleanup } = setup();
    try {
      const [alice, bob, carol] = await Promise.all(["alice", "bob", "carol"].map((u) => user(u)));
      await alice.createGroup(GROUP, ["bob"]);
      await alice.shareWithGroup(FIRST, GROUP);
      expect((await bob.openGroupShared(FIRST, GROUP)).key.equals(keys[FIRST])).toBe(true);

      const added = await alice.addMember(GROUP, "carol");
      expect(added.members).toEqual(["bob", "carol"]);
      expect(added.sent).toEqual(["carol-device-1"]);
      expect((await carol.openGroupShared(FIRST, GROUP)).key.equals(keys[FIRST])).toBe(true);
      // Bob still reads the re-encrypted entry with the sender key he has.
      expect((await bob.openGroupShared(FIRST, GROUP)).key.equals(keys[FIRST])).toBe(true);

      await alice.shareWithGroup(SECOND, GROUP);
      for (const member of [bob, carol]) {
        expect((await member.openGroupShared(SECOND, GROUP)).key.equals(keys[SECOND])).toBe(true);
      }
      expect(alice.members(GROUP)).toEqual(["bob", "carol"]);
    } finally {
      cleanup();
    }
  });

  test("removing a member rotates the sender key for the rest", async () => {
    const { keys, user, cleanup } = setup();
    try {
      const [alice, bob, carol] = await Promise.all(["alice", "bob", "carol"].map((u) => user(u)));
      await alice.createGroup(GROUP, ["bob", "carol"]);
      await alice.shareWithGroup(FIRST, GROUP);
      expect((await carol.openGroupShared(FIRST, GROUP)).key.equals(keys[FIRST])).toBe(true);

      expect(await alice.removeMember(GROUP, "carol")).toEqual({
        groupId: GROUP,
        members: ["bob"],
      });
      expect(alice.members(GROUP)).toEqual(["bob"]);
      // Bob gets the new sender key; earlier snapshots are re-encrypted with it.
      expect((await bob.openGroupShared(FIRST, GROUP)).key.equals(keys[FIRST])).toBe(true);

      await alice.shareWithGroup(SECOND, GROUP);
      expect((await bob.openGroupShared(SECOND, GROUP)).key.equals(keys[SECOND])).toBe(true);
      expect((await rejection(carol.openGroupShared(SECOND, GROUP))).message).toContain(
        "no key was shared with this device"
      );
    } finally {
      cleanup();
    }
  });

  test("rekeySnapshot re-encrypts a rotated session key", async () => {
    const { keys, user, cleanup } = setup();
    try {
      const [alice, bob] = await Promise.all(["alice", "bob"].map((u) => user(u)));
      await alice.createGroup(GROUP, ["bob"]);
      await alice.shareWithGroup(FIRST, GROUP);
      expect((await bob.openGroupShared(FIRST, GROUP)).key.equals(keys[FIRST])).toBe(true);

      keys[FIRST] = Buffer.alloc(32, 9);
      expect(await alice.rekeySnapshot(FIRST)).toEqual([GROUP]);
      expect(await alice.rekeySnapshot(SECOND)).toEqual([]);
      expect((await bob.openGroupShared(FIRST, GROUP)).key.equals(keys[FIRST])).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("distributes to every device of a member", async () => {
    const { keys, user, cleanup } = setup();
    try {
      const alice = await user("alice");
      const phones = [await user("bob", 1), await user("bob", 2)];
      await alice.createGroup(GROUP, ["bob"]);
      await alice.shareWithGroup(FIRST, GROUP);
      for (const phone of phones) {
        expect((await phone.openGroupShared(FIRST, GROUP)).key.equals(keys[FIRST])).toBe(true);
      }
    } finally {
      cleanup();
    }
  });

  test("refuses unknown groups, duplicates and members without devices", async () => {
    const { user, cleanup } = setup();
    try {
      const alice = await user("alice");
      expect((await rejection(alice.shareWithGroup(FIRST, "nope"))).message).toContain(
        "Unknown group nope"
      );
      await alice.createGroup(GROUP, []);
      expect((await rejection(alice.createGroup(GROUP, []))).message).toContain("already exists");
      expect((await rejection(alice.addMember(GROUP, "nobody"))).message).toContain(
        "no published devices"
      );
    } finally {
      cleanup();
    }
  });
});
