import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  generateReaderKey,
  openReaderEntry,
  readerRecipientId,
  sealToReader,
} from "../src/reader-key.js";

const SESSION = "0198f3c2-aaaa-7bbb-8ccc-000000000001";

/** Open a reader entry the way the browser does, with WebCrypto only. */
const openWithWebCrypto = async (privateKey, sessionId, ciphertext) => {
  const { subtle } = globalThis.crypto;
  const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const envelope = JSON.parse(new TextDecoder().decode(bytes(ciphertext)));
  const jwk = privateKey.export({ format: "jwk" });
  const reader = await subtle.importKey("jwk", jwk, { name: "X25519" }, false, ["deriveBits"]);
  const readerPublic = bytes(Buffer.from(jwk.x, "base64url").toString("base64"));
  const epk = bytes(envelope.epk);
  const ephemeral = await subtle.importKey("raw", epk, { name: "X25519" }, false, []);
  const shared = await subtle.deriveBits({ name: "X25519", public: ephemeral }, reader, 256);
  const info = new TextEncoder().encode(`chealt-reader:v1:${sessionId}`);
  const hkdf = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const aes = await subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array([...epk, ...readerPublic]), info },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: bytes(envelope.iv), additionalData: info },
    aes,
    bytes(envelope.ct)
  );
  return Buffer.from(plain);
};

describe("reader entries", () => {
  const reader = generateReaderKey();
  const key = randomBytes(32);

  test("the recipient id is <userId>-reader", () => {
    expect(readerRecipientId("alice")).toBe("alice-reader");
  });

  test("round-trips a session key", () => {
    expect(
      openReaderEntry(reader.privateKey, SESSION, sealToReader(reader.publicKey, SESSION, key))
    ).toEqual(key);
  });

  test("opens with WebCrypto (X25519, HKDF-SHA256, AES-GCM)", async () => {
    const sealed = sealToReader(reader.publicKey, SESSION, key);
    expect(await openWithWebCrypto(reader.privateKey, SESSION, sealed)).toEqual(key);
  });

  test("refuses another session, another reader key or a tampered entry", () => {
    const sealed = sealToReader(reader.publicKey, SESSION, key);
    expect(() => openReaderEntry(reader.privateKey, "other-session", sealed)).toThrow();
    expect(() => openReaderEntry(generateReaderKey().privateKey, SESSION, sealed)).toThrow();
    const envelope = JSON.parse(Buffer.from(sealed, "base64").toString("utf8"));
    const ct = Buffer.from(envelope.ct, "base64");
    ct[0] ^= 1;
    const tampered = Buffer.from(
      JSON.stringify({ ...envelope, ct: ct.toString("base64") })
    ).toString("base64");
    expect(() => openReaderEntry(reader.privateKey, SESSION, tampered)).toThrow();
  });

  test("each seal uses a fresh ephemeral key", () => {
    expect(sealToReader(reader.publicKey, SESSION, key)).not.toBe(
      sealToReader(reader.publicKey, SESSION, key)
    );
  });

  test("refuses a public key that is not 32 raw bytes", () => {
    expect(() => sealToReader(Buffer.alloc(31).toString("base64"), SESSION, key)).toThrow(
      "32-byte"
    );
  });
});
