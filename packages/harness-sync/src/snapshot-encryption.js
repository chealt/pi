// End-to-end encrypted sync (docs/architecture.md, "Encrypting snapshots").
// Entries stay plaintext in the local store. Before upload each entry is
// encrypted with its session's random AES-256-GCM session key, with the
// session id and sequence as associated data, so the server can neither read
// nor move or reorder entries. Only `type` and `id` stay readable, for the
// server's conflict checks. The session key reaches the owner's other devices
// as Signal messages (signal-session.js), one access-list entry per device;
// it is never uploaded in the clear.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { sessionMetadata } from "./protocol.js";

const ENVELOPE_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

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

/** The access-list recipient id of one of `userId`'s devices. */
const deviceRecipientId = (userId, deviceId) => `${userId}-device-${deviceId}`;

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
 * uploads this device's prekey bundle. Other methods pass through.
 */
const createEncryptedSyncClient = ({ client, device, userId, keysPath }) => {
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
    const bundles = await client.fetchPrekeyBundles(userId);
    for (const bundle of bundles) {
      const peer = { userId, deviceId: bundle.deviceId };
      const recipientId = deviceRecipientId(userId, bundle.deviceId);
      if (recipientId === selfRecipient || sent.has(recipientId)) {
        continue;
      }
      if (!(await device.hasSession(peer))) {
        await device.startSession({ ...bundle, userId });
      }
      const message = await device.encrypt(peer, key);
      const envelope = {
        v: ENVELOPE_VERSION,
        from: { userId, deviceId: String(self.deviceId) },
        ...message,
      };
      await client.putAccessEntry({
        snapshotId: sessionId,
        recipientId,
        ciphertext: b64(JSON.stringify(envelope)),
      });
      keys.markSent(sessionId, recipientId);
    }
  };

  /** The session key from this device's access-list entry. */
  const receiveKey = async (sessionId) => {
    const entries = await client.listAccessEntries(sessionId);
    const mine = entries.find((entry) => entry.recipientId === selfRecipient);
    if (mine === undefined) {
      throw new Error(`Session ${sessionId}: no key was shared with this device`);
    }
    const envelope = JSON.parse(unb64(mine.ciphertext).toString("utf8"));
    if (envelope.from?.userId !== userId) {
      throw new Error(`Session ${sessionId}: the key was not sent by one of ${userId}'s devices`);
    }
    const key = Buffer.from(await device.decrypt(envelope.from, envelope));
    keys.set(sessionId, key);
    return key;
  };

  const push = async (sessionId, entries) => {
    const key = sessionKey(sessionId);
    await shareKey(sessionId, key);
    const encrypted = entries.map((entry, sequence) =>
      encryptEntry(key, sessionId, sequence, entry)
    );
    const metadata = {
      origin: client.origin,
      ciphertext: seal(
        key,
        JSON.stringify(sessionMetadata(entries, client.origin)),
        metadataAad(sessionId)
      ),
    };
    return client.push(sessionId, encrypted, { metadata });
  };

  const pushStore = async (store, ids = store.list()) => {
    const results = [];
    for (const id of ids) {
      const entries = store.read(id);
      if (entries === undefined || entries.length === 0) {
        continue;
      }
      try {
        results.push({ id, ...(await push(id, entries)) });
      } catch (error) {
        results.push({ id, error });
      }
    }
    return results;
  };

  const pull = async (sessionId, store) => {
    const key = keys.get(sessionId) ?? (await receiveKey(sessionId));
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
    const key = keys.get(sessionId) ?? (await receiveKey(sessionId));
    return JSON.parse(open(key, metadata.ciphertext, metadataAad(sessionId)).toString("utf8"));
  };

  return { ...client, publish, push, pushStore, pull, openMetadata };
};

export { createEncryptedSyncClient, decryptEntry, deviceRecipientId, encryptEntry };
