import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemorySyncServer, createSyncClient } from "../index.js";
import {
  createSignalDevice,
  DEVICE_KEYS_PATH,
  loadOrCreateDeviceKeys,
  publishDevicePrekeys,
  SIGNAL_STATE_PATH,
} from "../signal.js";

const TOKEN = "secret";

const setup = () => {
  const agentDir = mkdtempSync(join(tmpdir(), "prekeys-"));
  const server = createMemorySyncServer({ token: TOKEN });
  const client = (userId) =>
    createSyncClient({
      url: "https://sync.test",
      token: TOKEN,
      userId,
      fetch: (url, init) => server.fetch(new Request(url, init)),
    });
  const publish = (options) =>
    publishDevicePrekeys({
      agentDir,
      client: client("alice"),
      userId: "alice",
      deviceId: 1,
      ...options,
    });
  const serverIds = () =>
    server.prekeys
      .get("alice")
      .get("1")
      .oneTimePrekeys.map(({ id }) => id);
  const cleanup = () => rmSync(agentDir, { recursive: true, force: true });
  return { agentDir, server, client, publish, serverIds, cleanup };
};

describe("publishDevicePrekeys", () => {
  test("publishes the bundle once and skips while enough prekeys are left", async () => {
    const { publish, serverIds, client, cleanup } = setup();
    try {
      expect(await publish()).toEqual({ published: true, oneTimePrekeys: 100, added: 0 });
      expect(await publish()).toEqual({ published: false, oneTimePrekeys: 100, added: 0 });
      // Fetches hand out prekeys; 80 left is still enough.
      for (let n = 0; n < 20; n += 1) {
        await client("bob").fetchPrekeyBundles("alice");
      }
      expect(await publish()).toEqual({ published: false, oneTimePrekeys: 80, added: 0 });
      expect(serverIds()).toHaveLength(80);
    } finally {
      cleanup();
    }
  });

  test("tops up below the minimum without republishing handed-out prekeys", async () => {
    const { agentDir, publish, serverIds, client, cleanup } = setup();
    try {
      await publish();
      const handedOut = [];
      for (let n = 0; n < 85; n += 1) {
        const [bundle] = await client("bob").fetchPrekeyBundles("alice");
        handedOut.push(bundle.oneTimePrekey.id);
      }
      expect(await publish()).toEqual({ published: true, oneTimePrekeys: 100, added: 85 });
      const ids = serverIds();
      expect(ids.filter((id) => handedOut.includes(id))).toEqual([]);
      expect(new Set(ids).size).toBe(100);
      // Handed-out prekeys stay local, since a peer may still use them.
      expect(loadOrCreateDeviceKeys(agentDir).preKeys).toHaveLength(185);
    } finally {
      cleanup();
    }
  });

  test("drops used prekeys and a new prekey starts a session", async () => {
    const { agentDir, publish, client, cleanup } = setup();
    try {
      loadOrCreateDeviceKeys(agentDir, { preKeyCount: 3 });
      await publish({ minimum: 2, target: 3 });
      const statePath = join(agentDir, SIGNAL_STATE_PATH);
      writeFileSync(statePath, JSON.stringify({ usedPreKeys: [1, 2] }));
      for (let n = 0; n < 2; n += 1) {
        await client("bob").fetchPrekeyBundles("alice");
      }
      expect(await publish({ minimum: 2, target: 3 })).toEqual({
        published: true,
        oneTimePrekeys: 3,
        added: 2,
      });
      const keys = JSON.parse(readFileSync(join(agentDir, DEVICE_KEYS_PATH), "utf8"));
      expect(keys.preKeys.map(({ id }) => id)).toEqual([3, 4, 5]);

      const alice = createSignalDevice({ keys, userId: "alice", deviceId: 1, statePath });
      const bobDir = mkdtempSync(join(tmpdir(), "bob-"));
      try {
        const bob = createSignalDevice({
          keys: loadOrCreateDeviceKeys(bobDir),
          userId: "bob",
          deviceId: 1,
        });
        await client("bob").fetchPrekeyBundles("alice"); // hands out 3
        const [bundle] = await client("bob").fetchPrekeyBundles("alice");
        expect(bundle.oneTimePrekey.id).toBe("4");
        await bob.startSession({ ...bundle, userId: "alice" });
        const message = await bob.encrypt(alice.address, new TextEncoder().encode("hi"));
        const plain = await alice.decrypt(bob.address, message);
        expect(new TextDecoder().decode(plain)).toBe("hi");
      } finally {
        rmSync(bobDir, { recursive: true, force: true });
      }
    } finally {
      cleanup();
    }
  });

  test("needs the stored user id and device id", async () => {
    const { agentDir, client, cleanup } = setup();
    try {
      await expect(
        publishDevicePrekeys({ agentDir, client: client("alice"), userId: "alice" })
      ).rejects.toThrow(TypeError);
    } finally {
      cleanup();
    }
  });
});
