import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySessionStore, appendArtifacts } from "@chealt/harness-store/interface";
import { createSyncClient } from "../src/client.js";
import { generateDeviceKeys } from "../src/device-keys.js";
import { createMemorySyncServer } from "../src/memory-server.js";
import { generateReaderKey, openReaderEntry } from "../src/reader-key.js";
import { createSignalDevice } from "../src/signal-session.js";
import {
  createEncryptedSyncClient,
  decryptAgentEvent,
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
  const deviceFor = (userId, deviceId, { now } = {}) => {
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
      ...(now === undefined ? {} : { now }),
    });
  };
  const raw = createSyncClient({ url: "https://sync.test", token: TOKEN, fetch });
  return {
    server,
    raw,
    dir,
    fetch,
    deviceFor,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
};

/** What the server holds for a session, read without decrypting. */
const serverEntries = async (raw) => {
  const store = new MemorySessionStore();
  await raw.pull(SESSION, store);
  return store.read(SESSION);
};

describe("encrypted sync", () => {
  test("encrypts live agent events with the session key, once it has one", async () => {
    const { server, deviceFor, cleanup } = setup();
    try {
      const laptop = deviceFor("alice", 1);
      await laptop.publish();
      const event = {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: SECRET_TEXT },
      };
      // No push yet: no key, so nothing is sent.
      expect(await laptop.pushAgentEvents(SESSION, [event])).toBe(0);
      expect(server.agentEvents.get(SESSION)).toBeUndefined();

      await laptop.push(SESSION, entries());
      expect(await laptop.pushAgentEvents(SESSION, [event])).toBe(1);
      const [sent] = server.agentEvents.get(SESSION);
      expect(sent.type).toBe("encrypted");
      expect(JSON.stringify(sent)).not.toContain(SECRET_TEXT);
      const key = await laptop.sessionKey(SESSION);
      expect(decryptAgentEvent(key, SESSION, sent)).toEqual(event);
      // Bound to the session: another session's key context doesn't open it.
      expect(() => decryptAgentEvent(key, "0198f3c2-aaaa-7bbb-8ccc-000000000009", sent)).toThrow();
    } finally {
      cleanup();
    }
  });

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

  test("encrypts the artifacts with the rest of the metadata", async () => {
    const { raw, deviceFor, cleanup } = setup();
    try {
      const laptop = deviceFor("alice", 1);
      const desktop = deviceFor("alice", 2);
      await laptop.publish();
      await desktop.publish();

      const local = new MemorySessionStore();
      local.write(SESSION, entries());
      appendArtifacts(local, SESSION, { prs: ["https://github.com/me/secret-project/pull/1"] });
      await laptop.push(SESSION, local.read(SESSION));

      const status = await raw.status(SESSION);
      expect(JSON.stringify(status.metadata)).not.toContain("secret-project");
      expect((await desktop.openMetadata(SESSION, status.metadata)).artifacts).toEqual({
        commits: [],
        issues: [],
        prs: ["https://github.com/me/secret-project/pull/1"],
      });
    } finally {
      cleanup();
    }
  });

  test("encrypts tool calls and artifact events with the rest of the metadata", async () => {
    const { raw, deviceFor, cleanup } = setup();
    try {
      const laptop = deviceFor("alice", 1);
      const desktop = deviceFor("alice", 2);
      await laptop.publish();
      await desktop.publish();

      const event = {
        kind: "pr",
        action: "created",
        ref: "me/secret-project#1",
        toolCallId: "call-1",
      };
      const local = new MemorySessionStore();
      local.write(SESSION, [
        ...entries(),
        {
          type: "message",
          id: "tc",
          message: {
            role: "assistant",
            content: [{ type: "toolCall", id: "call-1", name: "secret-tool", arguments: {} }],
          },
        },
        {
          type: "custom",
          id: "ev",
          customType: "session_artifact_events",
          data: { events: [event] },
        },
      ]);
      await laptop.push(SESSION, local.read(SESSION));

      const status = await raw.status(SESSION);
      expect(JSON.stringify(status.metadata)).not.toContain("secret");
      const metadata = await desktop.openMetadata(SESSION, status.metadata);
      expect(metadata.toolCalls).toEqual([{ name: "secret-tool", toolCallId: "call-1" }]);
      expect(metadata.artifactEvents).toEqual([event]);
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

describe("reader entries", () => {
  const OTHER = "0198f3c2-aaaa-7bbb-8ccc-000000000002";

  const putReader = (server, userId, publicKey) =>
    server.fetch(
      new Request(`https://sync.test/v1/reader-key/${userId}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ publicKey, wrappedKeys: {} }),
      })
    );

  const readerEntry = async (raw, sessionId) =>
    (await raw.listAccessEntries(sessionId)).find(
      ({ recipientId }) => recipientId === "alice-reader"
    );

  test("push seals the session key to the reader key, and the browser decrypts with it", async () => {
    const { server, raw, deviceFor, cleanup } = setup();
    try {
      const reader = generateReaderKey();
      await putReader(server, "alice", reader.publicKey);
      const laptop = deviceFor("alice", 1);
      await laptop.publish();
      await laptop.push(SESSION, entries());

      const entry = await readerEntry(raw, SESSION);
      const key = openReaderEntry(reader.privateKey, SESSION, entry.ciphertext);
      const stored = await serverEntries(raw);
      expect(
        stored.map((sealed, sequence) => decryptEntry(key, SESSION, sequence, sealed))
      ).toEqual(entries());

      // Sealed once per reader key, not on every push.
      server.access.get(SESSION).delete("recipients:alice-reader");
      await laptop.push(SESSION, entries());
      expect(await readerEntry(raw, SESSION)).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("without a reader key there is no entry, and it is checked again later", async () => {
    const { server, raw, deviceFor, cleanup } = setup();
    try {
      let clock = 0;
      const laptop = deviceFor("alice", 1, { now: () => clock });
      await laptop.publish();
      await laptop.push(SESSION, entries());
      expect(await readerEntry(raw, SESSION)).toBeUndefined();

      const reader = generateReaderKey();
      await putReader(server, "alice", reader.publicKey);
      await laptop.push(SESSION, entries());
      expect(await readerEntry(raw, SESSION)).toBeUndefined();

      clock += 10 * 60 * 1000;
      await laptop.push(SESSION, entries());
      const entry = await readerEntry(raw, SESSION);
      expect(openReaderEntry(reader.privateKey, SESSION, entry.ciphertext)).toHaveLength(32);
    } finally {
      cleanup();
    }
  });

  test("the first push seals every key already in the key store", async () => {
    const { server, raw, dir, fetch, deviceFor, cleanup } = setup();
    try {
      const laptop = deviceFor("alice", 1);
      const desktop = deviceFor("alice", 2);
      await laptop.publish();
      await desktop.publish();
      await laptop.push(SESSION, entries());
      await desktop.pull(SESSION, new MemorySessionStore());

      const reader = generateReaderKey();
      await putReader(server, "alice", reader.publicKey);
      // The desktop has not looked for a reader key yet: its first push sweeps.
      await desktop.push(OTHER, entries());
      for (const id of [SESSION, OTHER]) {
        const entry = await readerEntry(raw, id);
        expect(openReaderEntry(reader.privateKey, id, entry.ciphertext)).toHaveLength(32);
      }
      expect(await desktop.sealReaderEntries()).toEqual([]);

      // A new reader key gets new entries (on a client that fetches it anew).
      const next = generateReaderKey();
      await putReader(server, "alice", next.publicKey);
      // The desktop restarted: a new client over the same key store.
      const desktopAgain = createEncryptedSyncClient({
        client: createSyncClient({
          url: "https://sync.test",
          token: TOKEN,
          userId: "alice",
          fetch,
        }),
        device: { address: { userId: "alice", deviceId: 2 } },
        userId: "alice",
        keysPath: join(dir, "alice-2-keys.json"),
      });
      expect((await desktopAgain.sealReaderEntries()).sort()).toEqual([SESSION, OTHER].sort());
      const entry = await readerEntry(raw, SESSION);
      expect(openReaderEntry(next.privateKey, SESSION, entry.ciphertext)).toHaveLength(32);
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
