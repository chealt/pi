import {
  deriveWrappingKey,
  exportReaderPublicKey,
  generateReaderKey,
  unwrapReaderKey,
  wrapReaderKey,
} from "./reader-wrap.js";

/**
 * Unlocking the account reader key on sign-in (#194, docs/architecture.md,
 * "Reading in the browser (reader key)"). Right after a passkey ceremony
 * that gave a PRF output, the page fetches this passkey's wrapped copy and
 * unwraps it into a non-extractable X25519 key. Pages are full loads, so the
 * key is kept in IndexedDB, which stores a CryptoKey without exposing its
 * bytes; it stays usable but never extractable, and is removed on sign-out.
 * Next to it the store keeps this passkey's wrapped copy and its
 * (non-extractable) wrapping key, so a passkey added later can get its own
 * copy (#198): WebCrypto can't wrap a non-extractable key.
 */

const DB_NAME = "chealt-reader";
const STORE = "keys";
const ENTRY = "reader";

const request = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const open = () => {
  const req = indexedDB.open(DB_NAME, 1);
  req.onupgradeneeded = () => req.result.createObjectStore(STORE);
  return request(req);
};

const inStore = async (mode, act) => {
  const db = await open();
  try {
    return await request(act(db.transaction(STORE, mode).objectStore(STORE)));
  } finally {
    db.close();
  }
};

/** The browser's IndexedDB store of `{ userId, privateKey, wrappedKey, wrappingKey }`. */
const indexedDbStore = {
  get: () => inStore("readonly", (store) => store.get(ENTRY)),
  set: (value) => inStore("readwrite", (store) => store.put(value, ENTRY)),
  clear: () => inStore("readwrite", (store) => store.delete(ENTRY)),
};

const readerKeyUrl = (userId) => `/api/v1/reader-key/${encodeURIComponent(userId)}`;

/**
 * Creates the account's first reader key (#197): generates an X25519 pair,
 * wraps the private half under `prfOutput` and uploads it as the only copy,
 * for `credentialId`. Keeps and returns a non-extractable private key.
 * Uploading replaces every wrapped copy, so call it only when the account
 * has no reader key.
 */
const createReaderKey = async ({
  userId,
  prfOutput,
  credentialId,
  fetch = globalThis.fetch,
  store = indexedDbStore,
}) => {
  const wrappingKey = await deriveWrappingKey(prfOutput);
  const pair = await generateReaderKey();
  const wrapped = await wrapReaderKey(pair.privateKey, wrappingKey);
  const response = await fetch(readerKeyUrl(userId), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      publicKey: await exportReaderPublicKey(pair.publicKey),
      wrappedKeys: { [credentialId]: wrapped },
    }),
  });
  if (!response.ok) {
    throw new Error(`Uploading the reader key failed (${response.status})`);
  }
  // Keep the non-extractable form, not the extractable generated key.
  const privateKey = await unwrapReaderKey(wrapped, wrappingKey);
  await store.set({ userId, privateKey, wrappedKey: wrapped, wrappingKey });
  return privateKey;
};

/**
 * Fetches this passkey's wrapped reader key for `userId` and unwraps it with
 * `prfOutput`; keeps and returns the private key. When the account has no
 * reader key yet and `credentialId` is given, creates one (createReaderKey).
 * Returns null when there is none to unlock, or the account has a key but no
 * copy for this passkey (#198 wraps it for new passkeys). Throws when the
 * copy doesn't unwrap.
 */
const unlockReaderKey = async ({
  userId,
  prfOutput,
  credentialId,
  fetch = globalThis.fetch,
  store = indexedDbStore,
}) => {
  await store.clear();
  const response = await fetch(readerKeyUrl(userId));
  if (response.status === 404) {
    return credentialId ? createReaderKey({ userId, prfOutput, credentialId, fetch, store }) : null;
  }
  if (!response.ok) {
    throw new Error(`Fetching the reader key failed (${response.status})`);
  }
  const { wrappedKey } = await response.json();
  if (typeof wrappedKey !== "string") {
    return null;
  }
  const wrappingKey = await deriveWrappingKey(prfOutput);
  const privateKey = await unwrapReaderKey(wrappedKey, wrappingKey);
  await store.set({ userId, privateKey, wrappedKey, wrappingKey });
  return privateKey;
};

/** The unlocked reader key of `userId` in this browser, or null. */
const loadReaderKey = async (userId, store = indexedDbStore) => {
  const entry = await store.get();
  return entry?.userId === userId ? entry.privateKey : null;
};

/**
 * Wraps the unlocked reader key of `userId` for a newly added passkey
 * (`credentialId`, `prfOutput`) and uploads that one copy. Returns false
 * when no key is unlocked for `userId`; throws when the upload fails.
 */
const addPasskeyWrap = async ({
  userId,
  prfOutput,
  credentialId,
  fetch = globalThis.fetch,
  store = indexedDbStore,
}) => {
  const entry = await store.get();
  if (entry?.userId !== userId || !entry.wrappedKey || !entry.wrappingKey) {
    return false;
  }
  // Extractable only here, to be wrapped under the new passkey.
  const extractable = await unwrapReaderKey(entry.wrappedKey, entry.wrappingKey, true);
  const wrappedKey = await wrapReaderKey(extractable, await deriveWrappingKey(prfOutput));
  const response = await fetch(
    `${readerKeyUrl(userId)}/wraps/${encodeURIComponent(credentialId)}`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wrappedKey }),
    }
  );
  if (!response.ok) {
    throw new Error(`Uploading the passkey's reader key copy failed (${response.status})`);
  }
  return true;
};

/** Forgets the unlocked reader key (on sign-out). */
const clearReaderKey = (store = indexedDbStore) => store.clear();

export {
  addPasskeyWrap,
  clearReaderKey,
  createReaderKey,
  indexedDbStore,
  loadReaderKey,
  unlockReaderKey,
};
