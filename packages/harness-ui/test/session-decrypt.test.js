import { describe, expect, test } from "bun:test";
import { createCipheriv, randomBytes } from "node:crypto";
// Fixtures come from harness-sync's own sealing and entry encryption.
import { sealToReader } from "../../harness-sync/src/reader-key.js";
import { encryptAgentEvent, encryptEntry } from "../../harness-sync/src/snapshot-encryption.js";
import { exportReaderPublicKey, generateReaderKey } from "../src/scripts/reader-wrap.js";
import {
  decryptAgentEvent,
  decryptEntry,
  decryptSession,
  openReaderEntry,
  sessionKey,
} from "../src/scripts/session-decrypt.js";

// What sessionMetadata records, including the log index the side panel uses.
const plainMetadata = {
  cwd: "/work",
  toolCalls: [{ name: "bash", toolCallId: "call-1" }],
  artifactEvents: [{ kind: "pr", action: "created", ref: "o/r#1", toolCallId: "call-1" }],
};

// As snapshot-encryption.js seals metadata.
const sealMetadata = (key, sessionId, metadata) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`chealt-metadata:v1:${sessionId}`));
  const body = Buffer.concat([cipher.update(JSON.stringify(metadata)), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64");
};

/** A reader key whose private half is non-extractable, as after unlocking. */
const readerKey = async () => {
  const pair = await generateReaderKey();
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "X25519" }, false, [
    "deriveBits",
  ]);
  return { publicKey: await exportReaderPublicKey(pair.publicKey), privateKey };
};

const entries = [
  { type: "session", id: "s1", cwd: "/work" },
  { type: "message", id: "m1", message: { role: "user", content: "hello" } },
];

const fixture = async (sessionId = "s1") => {
  const reader = await readerKey();
  const key = randomBytes(32);
  return {
    reader,
    key,
    access: [
      { snapshotId: sessionId, recipientId: "alice-d1", ciphertext: "signal" },
      {
        snapshotId: sessionId,
        recipientId: "alice-reader",
        ciphertext: sealToReader(reader.publicKey, sessionId, key),
      },
    ],
    encrypted: entries.map((entry, sequence) => encryptEntry(key, sessionId, sequence, entry)),
    metadata: { origin: "laptop", ciphertext: sealMetadata(key, sessionId, plainMetadata) },
  };
};

const api = (status, body) => {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetch };
};

describe("session-decrypt", () => {
  test("decrypts entries and metadata with the reader entry", async () => {
    const { reader, access, encrypted, metadata } = await fixture();
    const { calls, fetch } = api(200, { entries: access });
    const session = await decryptSession({
      userId: "alice",
      sessionId: "s1",
      entries: encrypted,
      metadata,
      fetch,
      loadKey: async (userId) => (userId === "alice" ? reader.privateKey : null),
    });
    expect(calls).toEqual(["/api/v1/sync/access/s1"]);
    expect(session).toEqual({ entries, metadata: plainMetadata });
  });

  test("decrypts live agent events, bound to their session", async () => {
    const { reader, access, key: raw } = await fixture();
    const { fetch } = api(200, { entries: access });
    const key = await sessionKey({
      userId: "alice",
      sessionId: "s1",
      fetch,
      loadKey: async () => reader.privateKey,
    });
    const event = {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "hi" },
    };
    const sealed = encryptAgentEvent(raw, "s1", event);
    expect(await decryptAgentEvent(key, "s1", sealed)).toEqual(event);
    await expect(decryptAgentEvent(key, "s2", sealed)).rejects.toThrow();
    expect(await decryptAgentEvent(key, "s1", { type: "agent_end" })).toEqual({
      type: "agent_end",
    });
  });

  test("the session key is non-extractable", async () => {
    const { reader, access } = await fixture();
    const key = await openReaderEntry(reader.privateKey, "s1", access[1].ciphertext);
    expect(key.extractable).toBe(false);
  });

  test("passes plaintext sessions through without fetching", async () => {
    const { calls, fetch } = api(500, {});
    const session = await decryptSession({ userId: "alice", sessionId: "s1", entries, fetch });
    expect(session.entries).toEqual(entries);
    expect(calls).toEqual([]);
  });

  test("is null without an unlocked reader key", async () => {
    const { encrypted } = await fixture();
    const { calls, fetch } = api(200, { entries: [] });
    const session = await decryptSession({
      userId: "alice",
      sessionId: "s1",
      entries: encrypted,
      fetch,
      loadKey: async () => null,
    });
    expect(session).toBeNull();
    expect(calls).toEqual([]);
  });

  test("is null without a reader entry", async () => {
    const { reader, access, encrypted } = await fixture();
    const loadKey = async () => reader.privateKey;
    for (const [status, body] of [
      [200, { entries: [access[0]] }],
      [404, { error: "not found" }],
    ]) {
      const { fetch } = api(status, body);
      expect(
        await decryptSession({
          userId: "alice",
          sessionId: "s1",
          entries: encrypted,
          fetch,
          loadKey,
        })
      ).toBeNull();
    }
  });

  test("rejects a reader entry for another session", async () => {
    const { reader, access } = await fixture("s2");
    await expect(openReaderEntry(reader.privateKey, "s1", access[1].ciphertext)).rejects.toThrow();
  });

  test("rejects another reader key", async () => {
    const { access } = await fixture();
    const other = await readerKey();
    await expect(openReaderEntry(other.privateKey, "s1", access[1].ciphertext)).rejects.toThrow();
  });

  test("rejects a moved or relabelled entry", async () => {
    const { reader, access, encrypted } = await fixture();
    const { fetch } = api(200, { entries: access });
    const key = await sessionKey({
      userId: "alice",
      sessionId: "s1",
      fetch,
      loadKey: async () => reader.privateKey,
    });
    expect(await decryptEntry(key, "s1", 1, encrypted[1])).toEqual(entries[1]);
    await expect(decryptEntry(key, "s1", 0, encrypted[1])).rejects.toThrow();
    await expect(decryptEntry(key, "s1", 1, { ...encrypted[1], id: "m2" })).rejects.toThrow(
      "does not match"
    );
  });

  test("fails on an access list error", async () => {
    const { reader } = await fixture();
    const { fetch } = api(503, {});
    await expect(
      sessionKey({
        userId: "alice",
        sessionId: "s1",
        fetch,
        loadKey: async () => reader.privateKey,
      })
    ).rejects.toThrow("503");
  });
});
