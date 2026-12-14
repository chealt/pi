import { deriveWrappingKey, unwrapReaderKey } from "./reader-wrap.js";

/**
 * Unlocking the account reader key on sign-in (#194, docs/architecture.md,
 * "Reading in the browser (reader key)"). Right after a passkey ceremony
 * that gave a PRF output, the page fetches this passkey's wrapped copy and
 * unwraps it into a non-extractable X25519 key. Pages are full loads, so the
 * key is kept in IndexedDB, which stores a CryptoKey without exposing its
 * bytes; it stays usable but never extractable, and is removed on sign-out.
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

/** The browser's IndexedDB store of `{ userId, privateKey }`. */
const indexedDbStore = {
  get: () => inStore("readonly", (store) => store.get(ENTRY)),
  set: (value) => inStore("readwrite", (store) => store.put(value, ENTRY)),
  clear: () => inStore("readwrite", (store) => store.delete(ENTRY)),
};

/**
 * Fetches this passkey's wrapped reader key for `userId` and unwraps it with
 * `prfOutput`; keeps and returns the private key. Returns null when the
 * account has no reader key or none wrapped for this passkey (#197 creates
 * one). Throws when the copy doesn't unwrap.
 */
const unlockReaderKey = async ({
  userId,
  prfOutput,
  fetch = globalThis.fetch,
  store = indexedDbStore,
}) => {
  await store.clear();
  const response = await fetch(`/api/v1/reader-key/${encodeURIComponent(userId)}`);
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`Fetching the reader key failed (${response.status})`);
  }
  const { wrappedKey } = await response.json();
  if (typeof wrappedKey !== "string") {
    return null;
  }
  const privateKey = await unwrapReaderKey(wrappedKey, await deriveWrappingKey(prfOutput));
  await store.set({ userId, privateKey });
  return privateKey;
};

/** The unlocked reader key of `userId` in this browser, or null. */
const loadReaderKey = async (userId, store = indexedDbStore) => {
  const entry = await store.get();
  return entry?.userId === userId ? entry.privateKey : null;
};

/** Forgets the unlocked reader key (on sign-out). */
const clearReaderKey = (store = indexedDbStore) => store.clear();

export { clearReaderKey, indexedDbStore, loadReaderKey, unlockReaderKey };
