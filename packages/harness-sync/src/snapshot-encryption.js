// End-to-end encrypted sync (docs/architecture.md, "Encrypting snapshots").
// Entries stay plaintext in the local store. Before upload each entry is
// encrypted with its session's random AES-256-GCM session key, with the
// session id and sequence as associated data, so the server can neither read
// nor move or reorder entries. Only `type` and `id` stay readable, for the
// server's conflict checks. The session key reaches the owner's other devices
// as Signal messages (signal-session.js), one access-list entry per device;
// it is never uploaded in the clear. It is also sealed to the account reader
// key as a `<userId>-reader` entry, so the browser can read it (reader-key.js).
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { sessionMetadata } from "./protocol.js";
import { readerRecipientId, sealToReader } from "./reader-key.js";
import { createSnapshotSharing, deviceRecipientId, receiveKey, sendKey } from "./share.js";

const ENVELOPE_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** How long a missing reader key is remembered before asking the server again. */
const READER_KEY_RETRY_MS = 10 * 60 * 1000;

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const unb64 = (text) => Buffer.from(text, "base64");

const seal = (key, plaintext, aad) => {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return b64(Buffer.concat([iv, body, cipher.getAuthTag()]));
};

const open = (key, sealed, aad) => {
  const bytes = unb64(sealed);
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, IV_BYTES));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
  return Buffer.concat([
    decipher.update(bytes.subarray(IV_BYTES, bytes.length - TAG_BYTES)),
    decipher.final(),
  ]);
};

const entryAad = (sessionId, sequence) =>
  `chealt-entry:v${ENVELOPE_VERSION}:${sessionId}:${sequence}`;
const metadataAad = (sessionId) => `chealt-metadata:v${ENVELOPE_VERSION}:${sessionId}`;
const agentEventAad = (sessionId) => `chealt-agent:v${ENVELOPE_VERSION}:${sessionId}`;

/**
 * Encrypt a live agent event (agent-events.js): only `type: "encrypted"`
 * stays readable, as the cloud requires a `type`.
 */
const encryptAgentEvent = (key, sessionId, event) => ({
  type: "encrypted",
  ciphertext: seal(key, JSON.stringify(event), agentEventAad(sessionId)),
});

/** Decrypt a live agent event of `sessionId`. */
const decryptAgentEvent = (key, sessionId, event) =>
  JSON.parse(open(key, event.ciphertext, agentEventAad(sessionId)).toString("utf8"));

/** Encrypt one entry at `sequence`; `type` and `id` stay readable. */
const encryptEntry = (key, sessionId, sequence, entry) => ({
  type: entry.type,
  id: entry.id,
  ciphertext: seal(key, JSON.stringify(entry), entryAad(sessionId, sequence)),
});

/** Decrypt one entry, checking it belongs to `sessionId` at `sequence`. */
const decryptEntry = (key, sessionId, sequence, entry) => {
  if (typeof entry?.ciphertext !== "string") {
    throw new Error(`Session ${sessionId}: entry ${sequence} is not encrypted`);
  }
  const plain = JSON.parse(
    open(key, entry.ciphertext, entryAad(sessionId, sequence)).toString("utf8")
  );
  if (plain.type !== entry.type || plain.id !== entry.id) {
    throw new Error(`Session ${sessionId}: entry ${sequence} does not match its ciphertext`);
  }
  return plain;
};

/**
 * Session keys this device holds, and which devices each was sent to. In
 * memory and, with `path`, in a JSON file (mode 0600): a Signal message
 * decrypts only once, so a received key must be kept.
 */
const createKeyStore = (path) => {
  let saved = {};
  if (path !== undefined) {
    try {
      saved = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      // No keys yet.
    }
  }
  const save = () => {
    if (path !== undefined) {
      writeFileSync(path, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 });
    }
  };
  return {
    get: (sessionId) => (saved[sessionId] === undefined ? undefined : unb64(saved[sessionId].key)),
    set: (sessionId, key) => {
      saved[sessionId] = { key: b64(key), sentTo: saved[sessionId]?.sentTo ?? [] };
      save();
    },
    list: () => Object.keys(saved),
    sentTo: (sessionId) => saved[sessionId]?.sentTo ?? [],
    markSent: (sessionId, recipient) => {
      saved[sessionId].sentTo.push(recipient);
      save();
    },
  };
};

/**
 * A sync client that encrypts end to end. `client` is a `createSyncClient`;
 * `device` a `createSignalDevice` for `userId`, whose bundle the owner's
 * other devices fetch with `client.fetchPrekeyBundles`; `keysPath` keeps
 * session keys across restarts.
 *
 * `push` and `pushStore` encrypt the entries and the metadata (all but the
 * origin), and send the session key to every other device of `userId` that
 * has not had it yet. `pull` decrypts into the store, getting the session key
 * from this device's access-list entry when it does not hold it. `publish()`
 * uploads this device's prekey bundle. `share`, `unshare` and `openShared`
 * share a session with another user (share.js); `openShared` keeps the key,
 * so the recipient's `pull` decrypts. `sessionKey(sessionId)` resolves to the
 * key this device holds or was sent (for `createGroupSharing`).
 *
 * Once the account has a reader key, `push` also seals the session key to it
 * as a `<userId>-reader` entry, and the first push seals every key in the key
 * store that has none yet (`sealReaderEntries()`, which resolves to the
 * session ids it sealed). Each key is sealed once per reader public key, so
 * a new reader key gets new entries. Other methods pass through.
 */
const createEncryptedSyncClient = ({ client, device, userId, keysPath, now = Date.now }) => {
  const keys = createKeyStore(keysPath);
  const self = device.address;
  const selfRecipient = deviceRecipientId(userId, self.deviceId);

  const publish = () => client.uploadPrekeys({ userId, ...device.publishedBundle() });

  const sessionKey = (sessionId) => {
    const existing = keys.get(sessionId);
    if (existing !== undefined) {
      return existing;
    }
    const key = randomBytes(32);
    keys.set(sessionId, key);
    return key;
  };

  /** Send the session key to the owner's devices that do not have it yet. */
  const shareKey = async (sessionId, key) => {
    const sent = new Set(keys.sentTo(sessionId));
    const recipients = await sendKey({
      client,
      device,
      snapshotId: sessionId,
      userId,
      key,
      skip: (recipientId) => recipientId === selfRecipient || sent.has(recipientId),
    });
    for (const recipientId of recipients) {
      keys.markSent(sessionId, recipientId);
    }
  };

  const readerId = readerRecipientId(userId);
  // The reader public key, or `undefined` until the account has one; a miss
  // is asked again after READER_KEY_RETRY_MS.
  let reader = { publicKey: undefined, checkedAt: -Infinity };
  const readerKey = async () => {
    if (reader.publicKey === undefined && now() - reader.checkedAt >= READER_KEY_RETRY_MS) {
      const fetched = await client.fetchReaderKey(userId);
      reader = { publicKey: fetched?.publicKey, checkedAt: now() };
    }
    return reader.publicKey;
  };

  /** Seal `key` to the reader key, once per reader public key. */
  const sealForReader = async (sessionId, key) => {
    const publicKey = await readerKey();
    if (publicKey === undefined) {
      return false;
    }
    const marker = `${readerId}:${publicKey}`;
    if (keys.sentTo(sessionId).includes(marker)) {
      return false;
    }
    await client.putAccessEntry({
      snapshotId: sessionId,
      recipientId: readerId,
      ciphertext: sealToReader(publicKey, sessionId, key),
    });
    keys.markSent(sessionId, marker);
    return true;
  };

  /** Seal every held key that has no reader entry yet. */
  const sealReaderEntries = async () => {
    const sealed = [];
    for (const sessionId of keys.list()) {
      if (await sealForReader(sessionId, keys.get(sessionId))) {
        sealed.push(sessionId);
      }
    }
    return sealed;
  };

  // The sweep runs once per client, on the first push after a reader key
  // exists; the markers in the key store keep it from resealing.
  let swept = false;
  const sweepOnce = async () => {
    if (!swept && (await readerKey()) !== undefined) {
      swept = true;
      await sealReaderEntries();
    }
  };

  /** The session key from this device's access-list entry, sent by the owner. */
  const ownKey = async (sessionId) => {
    const { key, from } = await receiveKey({ client, device, snapshotId: sessionId });
    if (from.userId !== userId) {
      throw new Error(`Session ${sessionId}: the key was not sent by one of ${userId}'s devices`);
    }
    keys.set(sessionId, key);
    return key;
  };

  // Only a key this device holds or was sent: share after the first push.
  const heldKey = async (sessionId) => keys.get(sessionId) ?? (await ownKey(sessionId));
  const sharing = createSnapshotSharing({ client, device, sessionKey: heldKey });

  /** Take a key another user shared, so `pull` and `openMetadata` can decrypt. */
  const openShared = async (sessionId) => {
    const shared = await sharing.openShared(sessionId);
    keys.set(sessionId, shared.key);
    return shared;
  };

  const push = async (sessionId, entries, { ended = false } = {}) => {
    const key = sessionKey(sessionId);
    await shareKey(sessionId, key);
    await sweepOnce();
    await sealForReader(sessionId, key);
    const encrypted = entries.map((entry, sequence) =>
      encryptEntry(key, sessionId, sequence, entry)
    );
    const metadata = {
      origin: client.origin,
      ciphertext: seal(
        key,
        JSON.stringify(sessionMetadata(entries, client.origin, { ended })),
        metadataAad(sessionId)
      ),
    };
    return client.push(sessionId, encrypted, { metadata, ended });
  };

  // Live agent events, encrypted with the session key. Only once a push
  // made (and shared) the key: until then, they're dropped.
  const pushAgentEvents = async (sessionId, events) => {
    const key = keys.get(sessionId);
    if (key === undefined) {
      return 0;
    }
    return client.pushAgentEvents(
      sessionId,
      events.map((event) => encryptAgentEvent(key, sessionId, event))
    );
  };

  const pushStore = async (store, ids = store.list(), options = {}) => {
    const results = [];
    for (const id of ids) {
      const entries = store.read(id);
      if (entries === undefined || entries.length === 0) {
        continue;
      }
      try {
        results.push({ id, ...(await push(id, entries, options)) });
      } catch (error) {
        results.push({ id, error });
      }
    }
    return results;
  };

  const pull = async (sessionId, store) => {
    const key = keys.get(sessionId) ?? (await ownKey(sessionId));
    const decrypt = (entry, sequence) => decryptEntry(key, sessionId, sequence, entry);
    // The client compares the local copy by `type` and `id`, which stay
    // readable, and writes what it pulls through this store, decrypted.
    const decrypting = {
      read: (id) => store.read(id),
      write: (id, entries) => store.write(id, entries.map(decrypt)),
      append: (id, entry) => store.append(id, decrypt(entry, (store.read(id) ?? []).length)),
    };
    return client.pull(sessionId, decrypting);
  };

  /** The session's decrypted metadata, from a `status` response. */
  const openMetadata = async (sessionId, metadata) => {
    const key = keys.get(sessionId) ?? (await ownKey(sessionId));
    return JSON.parse(open(key, metadata.ciphertext, metadataAad(sessionId)).toString("utf8"));
  };

  return {
    ...client,
    publish,
    push,
    pushAgentEvents,
    pushStore,
    pull,
    openMetadata,
    sealReaderEntries,
    sessionKey: heldKey,
    share: sharing.share,
    unshare: sharing.unshare,
    openShared,
  };
};

export {
  createEncryptedSyncClient,
  decryptAgentEvent,
  decryptEntry,
  deviceRecipientId,
  encryptAgentEvent,
  encryptEntry,
};
