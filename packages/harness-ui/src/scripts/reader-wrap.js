/**
 * Wrapping the account reader key under a passkey (#196, docs/architecture.md,
 * "Reading in the browser (reader key)"). The wrapping key is HKDF-SHA256
 * over the passkey's PRF output (prf.js); the X25519 private key is wrapped
 * with AES-256-GCM in PKCS #8 form, so it can be unwrapped straight into a
 * non-extractable WebCrypto key.
 *
 * Format of a wrapped key (the `wrappedKeys` values of
 * `PUT /v1/reader-key/:userId`): base64 of the JSON `{ v: 1, iv, ct }`, where
 * `iv` is the 12-byte nonce and `ct` the AES-GCM ciphertext of the PKCS #8
 * private key with the 16-byte tag appended, each base64. HKDF uses an empty
 * salt (the PRF output is already uniform) and info `chealt-reader:v1:wrap`,
 * which is also the associated data.
 */

const WRAP_VERSION = 1;
const IV_BYTES = 12;
const PRF_BYTES = 32;
const WRAP_INFO = new TextEncoder().encode(`chealt-reader:v${WRAP_VERSION}:wrap`);

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

const aesParams = (iv) => ({ name: "AES-GCM", iv, additionalData: WRAP_INFO });

/** The non-extractable AES-GCM key that wraps the reader key, from a PRF output. */
const deriveWrappingKey = async (prfOutput) => {
  if (!prfOutput || prfOutput.byteLength !== PRF_BYTES) {
    throw new Error("A PRF output is 32 bytes");
  }
  const secret = await crypto.subtle.importKey("raw", prfOutput, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: WRAP_INFO },
    secret,
    { name: "AES-GCM", length: 256 },
    false,
    ["wrapKey", "unwrapKey"]
  );
};

/** A new extractable X25519 reader key pair (extractable only to be wrapped). */
const generateReaderKey = () => crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);

/** The base64 raw 32-byte public key, as published on the cloud. */
const exportReaderPublicKey = async (publicKey) =>
  b64(await crypto.subtle.exportKey("raw", publicKey));

/** Wraps the reader private key under `wrappingKey`; returns the wrapped string. */
const wrapReaderKey = async (privateKey, wrappingKey) => {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = await crypto.subtle.wrapKey("pkcs8", privateKey, wrappingKey, aesParams(iv));
  return btoa(JSON.stringify({ v: WRAP_VERSION, iv: b64(iv), ct: b64(ct) }));
};

/**
 * Unwraps a wrapped string into a non-extractable X25519 private key for
 * `deriveBits` (extractable only when asked, to re-wrap it). Throws on a wrong key, a tampered copy or an unknown format.
 */
const unwrapReaderKey = async (wrapped, wrappingKey, extractable = false) => {
  let parsed;
  try {
    parsed = JSON.parse(atob(wrapped));
  } catch {
    throw new Error("Malformed wrapped reader key");
  }
  if (
    parsed?.v !== WRAP_VERSION ||
    typeof parsed.iv !== "string" ||
    typeof parsed.ct !== "string"
  ) {
    throw new Error("Unsupported wrapped reader key");
  }
  const iv = unb64(parsed.iv);
  if (iv.length !== IV_BYTES) {
    throw new Error("Malformed wrapped reader key");
  }
  return crypto.subtle.unwrapKey(
    "pkcs8",
    unb64(parsed.ct),
    wrappingKey,
    aesParams(iv),
    { name: "X25519" },
    extractable,
    ["deriveBits"]
  );
};

export {
  deriveWrappingKey,
  exportReaderPublicKey,
  generateReaderKey,
  unwrapReaderKey,
  WRAP_INFO,
  wrapReaderKey,
};
