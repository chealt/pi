import { loadReaderKey } from "./reader-key.js";

/**
 * Decrypting end-to-end encrypted sessions in the browser (#195,
 * docs/architecture.md, "Reading in the browser (reader key)"). The session
 * key comes from the session's `<userId>-reader` access-list entry, opened
 * with the unlocked reader key (reader-key.js) the way
 * harness-sync/src/reader-key.js seals it. Entries and metadata are then
 * opened with the associated data of harness-sync/src/snapshot-encryption.js:
 * `chealt-entry:v1:<sessionId>:<sequence>` and `chealt-metadata:v1:<sessionId>`,
 * and live agent events (#248) with `chealt-agent:v1:<sessionId>`.
 * A sealed value there is base64 of `iv (12 bytes) || ciphertext || tag`.
 */

const VERSION = 1;
const IV_BYTES = 12;
const RAW_KEY_BYTES = 32;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const concat = (a, b) => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};

const readerInfo = (sessionId) => encoder.encode(`chealt-reader:v${VERSION}:${sessionId}`);
const entryAad = (sessionId, sequence) =>
  encoder.encode(`chealt-entry:v${VERSION}:${sessionId}:${sequence}`);
const metadataAad = (sessionId) => encoder.encode(`chealt-metadata:v${VERSION}:${sessionId}`);
const agentEventAad = (sessionId) => encoder.encode(`chealt-agent:v${VERSION}:${sessionId}`);

/** The access-list recipient id of `userId`'s reader key. */
const readerRecipientId = (userId) => `${userId}-reader`;

/** The raw public key of an X25519 private CryptoKey, even a non-extractable one. */
const publicKeyOf = async (privateKey) => {
  // A non-extractable private key can't export its public half, so derive
  // it: X25519 with the base point (u = 9) gives the public key.
  const base = new Uint8Array(RAW_KEY_BYTES);
  base[0] = 9;
  const basePoint = await crypto.subtle.importKey("raw", base, { name: "X25519" }, false, []);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "X25519", public: basePoint }, privateKey, 256)
  );
};

/**
 * Opens a reader entry's `ciphertext` with the reader `privateKey`; resolves
 * to the session key as a non-extractable AES-GCM CryptoKey. Throws on a
 * wrong key, an entry for another session or an unknown format.
 */
const openReaderEntry = async (privateKey, sessionId, ciphertext) => {
  let envelope;
  try {
    envelope = JSON.parse(atob(ciphertext));
  } catch {
    throw new Error(`Session ${sessionId}: malformed reader entry`);
  }
  if (envelope?.v !== VERSION || [envelope.epk, envelope.iv, envelope.ct].some(notString)) {
    throw new Error(`Session ${sessionId}: unsupported reader entry`);
  }
  const epk = unb64(envelope.epk);
  if (epk.length !== RAW_KEY_BYTES) {
    throw new Error(`Session ${sessionId}: malformed reader entry`);
  }
  const ephemeral = await crypto.subtle.importKey("raw", epk, { name: "X25519" }, false, []);
  const shared = await crypto.subtle.deriveBits(
    { name: "X25519", public: ephemeral },
    privateKey,
    256
  );
  const secret = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const info = readerInfo(sessionId);
  const wrapping = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: concat(epk, await publicKeyOf(privateKey)), info },
    secret,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  const raw = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(envelope.iv), additionalData: info },
    wrapping,
    unb64(envelope.ct)
  );
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
};

const notString = (value) => typeof value !== "string";

/** Opens a sealed value (base64 `iv || ciphertext || tag`) into parsed JSON. */
const openJson = async (key, sealed, aad) => {
  const bytes = unb64(sealed);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.subarray(0, IV_BYTES), additionalData: aad },
    key,
    bytes.subarray(IV_BYTES)
  );
  return JSON.parse(decoder.decode(plain));
};

/** Whether `entry` (or metadata) is end-to-end encrypted. */
const isEncrypted = (value) => typeof value?.ciphertext === "string";

/**
 * Decrypts one entry at `sequence`, checking that its readable `type` and
 * `id` match the ciphertext. A plaintext entry is returned as is.
 */
const decryptEntry = async (key, sessionId, sequence, entry) => {
  if (!isEncrypted(entry)) {
    return entry;
  }
  const plain = await openJson(key, entry.ciphertext, entryAad(sessionId, sequence));
  if (plain?.type !== entry.type || plain?.id !== entry.id) {
    throw new Error(`Session ${sessionId}: entry ${sequence} does not match its ciphertext`);
  }
  return plain;
};

/** Decrypts a live agent event (`{ type: "encrypted", ciphertext }`); plaintext is returned as is. */
const decryptAgentEvent = (key, sessionId, event) =>
  isEncrypted(event) ? openJson(key, event.ciphertext, agentEventAad(sessionId)) : event;

/** Decrypts session metadata (`{ origin, ciphertext }`); plaintext is returned as is. */
const decryptMetadata = (key, sessionId, metadata) =>
  isEncrypted(metadata) ? openJson(key, metadata.ciphertext, metadataAad(sessionId)) : metadata;

/**
 * The session key of `sessionId` for `userId`, from its reader entry in
 * `GET /api/v1/sync/access/:sessionId`, or null when this browser has no
 * unlocked reader key or the session has no reader entry.
 */
const sessionKey = async ({
  userId,
  sessionId,
  fetch = globalThis.fetch,
  loadKey = loadReaderKey,
}) => {
  const privateKey = await loadKey(userId);
  if (privateKey === null || privateKey === undefined) {
    return null;
  }
  const response = await fetch(`/api/v1/sync/access/${encodeURIComponent(sessionId)}`);
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`Fetching the session's access list failed (${response.status})`);
  }
  const { entries = [] } = await response.json();
  const entry = entries.find((item) => item?.recipientId === readerRecipientId(userId));
  return entry === undefined ? null : openReaderEntry(privateKey, sessionId, entry.ciphertext);
};

/**
 * Decrypts a session's `entries` and `metadata`. Resolves to
 * `{ entries, metadata }`, or null when it can't be read in this browser
 * (no PRF-capable passkey, no reader key or no reader entry), so the page
 * shows it as encrypted. Throws when a ciphertext doesn't open.
 *
 * @param {{ userId: string, sessionId: string, entries?: any[], metadata?: any,
 *   fetch?: typeof globalThis.fetch, loadKey?: (userId: string) => Promise<any> }} options
 */
const decryptSession = async ({ userId, sessionId, entries = [], metadata, fetch, loadKey }) => {
  if (!entries.some(isEncrypted) && !isEncrypted(metadata)) {
    return { entries, metadata };
  }
  const key = await sessionKey({ userId, sessionId, fetch, loadKey });
  if (key === null) {
    return null;
  }
  return {
    entries: await Promise.all(
      entries.map((entry, sequence) => decryptEntry(key, sessionId, sequence, entry))
    ),
    metadata: await decryptMetadata(key, sessionId, metadata),
  };
};

export {
  decryptAgentEvent,
  decryptEntry,
  decryptMetadata,
  decryptSession,
  isEncrypted,
  openReaderEntry,
  readerRecipientId,
  sessionKey,
};
