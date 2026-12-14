import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySessionStore } from "@chealt/harness-store/interface";
import { createSyncClient } from "../src/client.js";
import { generateDeviceKeys } from "../src/device-keys.js";
import { createMemorySyncServer } from "../src/memory-server.js";
import { createSnapshotSharing } from "../src/share.js";
import { createSignalDevice } from "../src/signal-session.js";
import { createEncryptedSyncClient } from "../src/snapshot-encryption.js";

const TOKEN = "secret";
const SESSION = "0198f3c2-aaaa-7bbb-8ccc-000000000002";
const SECRET_TEXT = "shared with bob only";

const entries = () => [
  { type: "session", id: SESSION, cwd: "/home/alice/project", version: 3 },
  {
    type: "message",
    id: "m1",
    parentId: null,
    message: { role: "user", content: [{ type: "text", text: SECRET_TEXT }] },
  },
];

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
  const dir = mkdtempSync(join(tmpdir(), "share-"));
  const parts = (userId, deviceId) => {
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
    return { client, device };
  };
  const encrypted = (userId, deviceId) => {
    const { client, device } = parts(userId, deviceId);
    return createEncryptedSyncClient({
      client,
      device,
      userId,
      keysPath: join(dir, `${userId}-${deviceId}-keys.json`),
    });
  };
  return { server, parts, encrypted, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
};

describe("snapshot sharing", () => {
  test("alice shares, bob decrypts the same key, alice unshares, bob can no longer fetch it", async () => {
    const { server, parts, cleanup } = setup();
    try {
      const key = Buffer.alloc(32, 9);
      const alice = parts("alice", 1);
      const bob = parts("bob", 1);
      await alice.client.uploadPrekeys({ userId: "alice", ...alice.device.publishedBundle() });
      await bob.client.uploadPrekeys({ userId: "bob", ...bob.device.publishedBundle() });
      const aliceSharing = createSnapshotSharing({ ...alice, sessionKey: async () => key });
      const bobSharing = createSnapshotSharing({ ...bob, sessionKey: async () => undefined });

      expect(await aliceSharing.share(SESSION, "bob")).toEqual(["bob-device-1"]);
      const stored = JSON.stringify([...server.access.get(SESSION).values()]);
      expect(stored).not.toContain(key.toString("base64"));

      const opened = await bobSharing.openShared(SESSION);
      expect(opened.key.equals(key)).toBe(true);
      expect(opened.from).toEqual({ userId: "alice", deviceId: "1" });

      expect(await aliceSharing.unshare(SESSION, "bob")).toBe(1);
      expect((await rejection(bobSharing.openShared(SESSION))).message).toContain(
        "no key was shared with this device"
      );
    } finally {
      cleanup();
    }
  });

  test("shares with every device of the recipient, and unshares only theirs", async () => {
    const { parts, cleanup } = setup();
    try {
      const key = Buffer.alloc(32, 3);
      const alice = parts("alice", 1);
      const devices = [parts("bob", 1), parts("bob", 2), parts("bobby", 1)];
      for (const { client, device } of devices) {
        await client.uploadPrekeys({ userId: device.address.userId, ...device.publishedBundle() });
      }
      const sharing = createSnapshotSharing({ ...alice, sessionKey: async () => key });
      expect(await sharing.share(SESSION, "bob")).toEqual(["bob-device-1", "bob-device-2"]);
      await sharing.share(SESSION, "bobby");

      for (const { client, device } of devices) {
        const opened = await createSnapshotSharing({ client, device }).openShared(SESSION);
        expect(opened.key.equals(key)).toBe(true);
      }
      expect(await sharing.unshare(SESSION, "bob")).toBe(2);
      const left = await alice.client.listAccessEntries(SESSION);
      expect(left.map(({ recipientId }) => recipientId)).toEqual(["bobby-device-1"]);
    } finally {
      cleanup();
    }
  });

  test("refuses a recipient with no published devices", async () => {
    const { parts, cleanup } = setup();
    try {
      const alice = parts("alice", 1);
      const sharing = createSnapshotSharing({ ...alice, sessionKey: async () => Buffer.alloc(32) });
      expect((await rejection(sharing.share(SESSION, "nobody"))).message).toContain(
        "nobody has published no devices"
      );
    } finally {
      cleanup();
    }
  });

  test("through encrypted sync: bob pulls alice's session after she shares it", async () => {
    const { encrypted, cleanup } = setup();
    try {
      const alice = encrypted("alice", 1);
      const bob = encrypted("bob", 1);
      await alice.publish();
      await bob.publish();
      await alice.push(SESSION, entries());

      expect((await rejection(bob.pull(SESSION, new MemorySessionStore()))).message).toContain(
        "no key was shared with this device"
      );
      await alice.share(SESSION, "bob");
      await bob.openShared(SESSION);
      const store = new MemorySessionStore();
      expect((await bob.pull(SESSION, store)).pulled).toBe(2);
      expect(store.read(SESSION)).toEqual(entries());

      await alice.unshare(SESSION, "bob");
      expect((await rejection(bob.openShared(SESSION))).message).toContain(
        "no key was shared with this device"
      );
    } finally {
      cleanup();
    }
  });
});
