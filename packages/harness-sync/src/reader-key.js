// Reader entries (docs/architecture.md, "Reading in the browser (reader
// key)"). A session key is sealed to the account reader public key, an X25519
// key whose private half only the browser unwraps, with primitives WebCrypto
// has: ephemeral X25519 ECDH, HKDF-SHA256 and AES-256-GCM.
//
// Format of a reader entry's `ciphertext`: base64 of the JSON
// `{ v: 1, epk, iv, ct }`, where
//
// - `epk` is the ephemeral X25519 public key, raw (32 bytes), base64;
// - `iv` the 12-byte AES-GCM nonce, base64;
// - `ct` the AES-GCM ciphertext of the 32-byte session key with the 16-byte
//   tag appended (as WebCrypto returns it), base64.
//
// The AES key is HKDF-SHA256 over the ECDH shared secret, with salt
// `epk || readerPublicKey` (64 raw bytes) and info `chealt-reader:v1:<sessionId>`,
// 256 bits. The same info string is the AES-GCM associated data, so an entry
// cannot be moved to another session. The reader public key is the raw
// 32-byte X25519 key, base64, as stored by `PUT /v1/reader-key/:userId`.
import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";

const READER_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const RAW_KEY_BYTES = 32;

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const unb64 = (text) => Buffer.from(text, "base64");

/** The access-list recipient id of `userId`'s reader key. */
const readerRecipientId = (userId) => `${userId}-reader`;

const readerInfo = (sessionId) => `chealt-reader:v${READER_VERSION}:${sessionId}`;

/** A raw 32-byte X25519 public key as a Node KeyObject. */
const importPublicKey = (raw) => {
  if (raw.length !== RAW_KEY_BYTES) {
    throw new Error("A reader public key is a raw 32-byte X25519 key");
  }
  return createPublicKey({
    key: { kty: "OKP", crv: "X25519", x: raw.toString("base64url") },
    format: "jwk",
  });
};

const rawPublicKey = (keyObject) => Buffer.from(keyObject.export({ format: "jwk" }).x, "base64url");

const wrappingKey = (shared, epk, readerPublic, sessionId) =>
  Buffer.from(
    hkdfSync(
      "sha256",
      shared,
      Buffer.concat([epk, readerPublic]),
      Buffer.from(readerInfo(sessionId)),
      32
    )
  );

/** Seal `key` (the session key) to the base64 raw reader `publicKey`. */
const sealToReader = (publicKey, sessionId, key) => {
  const readerPublic = unb64(publicKey);
  const reader = importPublicKey(readerPublic);
  const ephemeral = generateKeyPairSync("x25519");
  const epk = rawPublicKey(ephemeral.publicKey);
  const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: reader });
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(
    "aes-256-gcm",
    wrappingKey(shared, epk, readerPublic, sessionId),
    iv
  );
  cipher.setAAD(Buffer.from(readerInfo(sessionId)));
  const ct = Buffer.concat([cipher.update(key), cipher.final(), cipher.getAuthTag()]);
  return b64(JSON.stringify({ v: READER_VERSION, epk: b64(epk), iv: b64(iv), ct: b64(ct) }));
};

/**
 * Open a reader entry with the reader `privateKey` (a Node X25519
 * KeyObject). The browser does the same with WebCrypto; this is the
 * reference and is used in tests.
 */
const openReaderEntry = (privateKey, sessionId, ciphertext) => {
  const envelope = JSON.parse(unb64(ciphertext).toString("utf8"));
  if (envelope.v !== READER_VERSION) {
    throw new Error(`Session ${sessionId}: unsupported reader entry`);
  }
  const epk = unb64(envelope.epk);
  const readerPublic = rawPublicKey(createPublicKey(privateKey));
  const shared = diffieHellman({ privateKey, publicKey: importPublicKey(epk) });
  const ct = unb64(envelope.ct);
  const decipher = createDecipheriv(
    "aes-256-gcm",
    wrappingKey(shared, epk, readerPublic, sessionId),
    unb64(envelope.iv)
  );
  decipher.setAAD(Buffer.from(readerInfo(sessionId)));
  decipher.setAuthTag(ct.subarray(ct.length - TAG_BYTES));
  return Buffer.concat([decipher.update(ct.subarray(0, ct.length - TAG_BYTES)), decipher.final()]);
};

/** A new reader key pair: `{ publicKey: base64 raw, privateKey: KeyObject }` (tests). */
const generateReaderKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return { publicKey: b64(rawPublicKey(publicKey)), privateKey };
};

export { generateReaderKey, openReaderEntry, readerRecipientId, sealToReader };
