import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySessionStore } from "@chealt/harness-store/interface";
import { createSyncClient } from "../src/client.js";
import { generateDeviceKeys } from "../src/device-keys.js";
import { createMemorySyncServer } from "../src/memory-server.js";
import { createSignalDevice } from "../src/signal-session.js";
import {
  createEncryptedSyncClient,
  decryptEntry,
  encryptEntry,
} from "../src/snapshot-encryption.js";

const TOKEN = "secret";
const SESSION = "0198f3c2-aaaa-7bbb-8ccc-000000000001";
const SECRET_TEXT = "the launch codes are 0000";

const entries = () => [
  { type: "session", id: SESSION, cwd: "/home/me/secret-project", version: 3 },
  {
    type: "message",
    id: "m1",
    parentId: null,
    message: { role: "user", content: [{ type: "text", text: SECRET_TEXT }] },
  },
  {
    type: "message",
    id: "m2",
    parentId: "m1",
    message: { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop" },
  },
];

/**
 * Rejection of `promise`. `expect(promise).rejects` never settles for
 * libsignal's native promises under bun test, so await it directly.
 */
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
  const dir = mkdtempSync(join(tmpdir(), "encrypted-sync-"));
  const deviceFor = (userId, deviceId) => {
    const client = createSyncClient({
      url: "https://sync.test",
      token: TOKEN,
      userId,
      origin: { runtime: "local", host: `device-${deviceId}` },
      fetch,
    });
    const device = createSignalDevice({
      keys: generateDeviceKeys({ preKeyCount: 5 }),
      userId,
      deviceId,
      statePath: join(dir, `${userId}-${deviceId}-signal.json`),
    });
    return createEncryptedSyncClient({
      client,
      device,
      userId,
      keysPath: join(dir, `${userId}-${deviceId}-keys.json`),
    });
  };
  const raw = createSyncClient({ url: "https://sync.test", token: TOKEN, fetch });
  return { server, raw, deviceFor, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
};

/** What the server holds for a session, read without decrypting. */
const serverEntries = async (raw) => {
  const store = new MemorySessionStore();
  await raw.pull(SESSION, store);
  return store.read(SESSION);
};

describe("encrypted sync", () => {
  test("the server stores only ciphertext, and another device of the owner reads it", async () => {
    const { raw, deviceFor, cleanup } = setup();
    try {
      const laptop = deviceFor("alice", 1);
      const desktop = deviceFor("alice", 2);
      await laptop.publish();
      await desktop.publish();

      const local = new MemorySessionStore();
      local.write(SESSION, entries());
      expect((await laptop.push(SESSION, local.read(SESSION))).sequence).toBe(3);

      const stored = await serverEntries(raw);
      expect(JSON.stringify(stored)).not.toContain(SECRET_TEXT);
      expect(JSON.stringify(stored)).not.toContain("secret-project");
      expect(stored.map(({ type, id }) => ({ type, id }))).toEqual(
        entries().map(({ type, id }) => ({ type, id }))
      );
      const status = await raw.status(SESSION);
      expect(Object.keys(status.metadata).sort()).toEqual(["ciphertext", "origin"]);
      expect(JSON.stringify(await raw.listAccessEntries(SESSION))).not.toContain(SECRET_TEXT);

      const pulled = new MemorySessionStore();
      expect((await desktop.pull(SESSION, pulled)).pulled).toBe(3);
      expect(pulled.read(SESSION)).toEqual(entries());
      expect(await desktop.openMetadata(SESSION, status.metadata)).toMatchObject({
        cwd: "/home/me/secret-project",
        status: "idle",
      });
    } finally {
      cleanup();
    }
  });

  test("both devices keep writing the session with the same key", async () => {
    const { deviceFor, cleanup } = setup();
    try {
      const laptop = deviceFor("alice", 1);
      const desktop = deviceFor("alice", 2);
      await laptop.publish();
      await desktop.publish();
      const first = entries().slice(0, 2);
      await laptop.push(SESSION, first);

      const desktopStore = new MemorySessionStore();
      await desktop.pull(SESSION, desktopStore);
      desktopStore.append(SESSION, entries()[2]);
      await desktop.push(SESSION, desktopStore.read(SESSION));

      const laptopStore = new MemorySessionStore();
      laptopStore.write(SESSION, first);
      expect((await laptop.pull(SESSION, laptopStore)).pulled).toBe(1);
      expect(laptopStore.read(SESSION)).toEqual(entries());
    } finally {
      cleanup();
    }
  });

  test("a device that joins later gets the key on the next push", async () => {
    const { deviceFor, cleanup } = setup();
    try {
      const laptop = deviceFor("alice", 1);
      await laptop.publish();
      await laptop.push(SESSION, entries().slice(0, 2));

      const phone = deviceFor("alice", 3);
      await phone.publish();
      expect((await rejection(phone.pull(SESSION, new MemorySessionStore()))).message).toContain(
        "no key was shared with this device"
      );
      await laptop.push(SESSION, entries());
      const store = new MemorySessionStore();
      await phone.pull(SESSION, store);
      expect(store.read(SESSION)).toEqual(entries());
    } finally {
      cleanup();
    }
  });

  test("another user's device cannot read the session", async () => {
    const { deviceFor, cleanup } = setup();
    try {
      const alice = deviceFor("alice", 1);
      const mallory = deviceFor("mallory", 1);
      await alice.publish();
      await mallory.publish();
      await alice.push(SESSION, entries());
      expect((await rejection(mallory.pull(SESSION, new MemorySessionStore()))).message).toContain(
        "no key was shared with this device"
      );
    } finally {
      cleanup();
    }
  });
});

describe("entry encryption", () => {
  const key = Buffer.alloc(32, 7);
  const entry = entries()[1];

  test("round-trips an entry", () => {
    expect(decryptEntry(key, SESSION, 1, encryptEntry(key, SESSION, 1, entry))).toEqual(entry);
  });

  test("refuses an entry moved to another sequence or session", () => {
    const sealed = encryptEntry(key, SESSION, 1, entry);
    expect(() => decryptEntry(key, SESSION, 2, sealed)).toThrow();
    expect(() => decryptEntry(key, "other-session", 1, sealed)).toThrow();
  });

  test("refuses a tampered entry or a swapped id", () => {
    const sealed = encryptEntry(key, SESSION, 1, entry);
    const bytes = Buffer.from(sealed.ciphertext, "base64");
    bytes[20] ^= 1;
    expect(() =>
      decryptEntry(key, SESSION, 1, { ...sealed, ciphertext: bytes.toString("base64") })
    ).toThrow();
    expect(() => decryptEntry(key, SESSION, 1, { ...sealed, id: "m9" })).toThrow(
      "does not match its ciphertext"
    );
  });
});
