import { describe, expect, test } from "bun:test";
import {
  deriveWrappingKey,
  exportReaderPublicKey,
  generateReaderKey,
  unwrapReaderKey,
  wrapReaderKey,
} from "../src/scripts/reader-wrap.js";

const prf = (fill) => new Uint8Array(32).fill(fill).buffer;

/** The X25519 shared secret of `privateKey` with `publicKey`, as bytes. */
const shared = async (privateKey, publicKey) =>
  new Uint8Array(
    await crypto.subtle.deriveBits({ name: "X25519", public: publicKey }, privateKey, 256)
  );

describe("reader-wrap", () => {
  test("round-trips into a non-extractable key that matches the original", async () => {
    const reader = await generateReaderKey();
    const wrapped = await wrapReaderKey(reader.privateKey, await deriveWrappingKey(prf(7)));
    const parsed = JSON.parse(atob(wrapped));
    expect(parsed.v).toBe(1);
    expect(Object.keys(parsed).sort()).toEqual(["ct", "iv", "v"]);

    const unwrapped = await unwrapReaderKey(wrapped, await deriveWrappingKey(prf(7)));
    expect(unwrapped.extractable).toBe(false);
    expect(unwrapped.algorithm.name).toBe("X25519");
    await expect(crypto.subtle.exportKey("pkcs8", unwrapped)).rejects.toThrow();

    const peer = await generateReaderKey();
    expect(await shared(unwrapped, peer.publicKey)).toEqual(
      await shared(reader.privateKey, peer.publicKey)
    );
  });

  test("derives the same wrapping key from the same PRF output only", async () => {
    const reader = await generateReaderKey();
    const wrapped = await wrapReaderKey(reader.privateKey, await deriveWrappingKey(prf(1)));
    await expect(unwrapReaderKey(wrapped, await deriveWrappingKey(prf(2)))).rejects.toThrow();
  });

  test("uses a fresh nonce for every wrap", async () => {
    const reader = await generateReaderKey();
    const key = await deriveWrappingKey(prf(3));
    const a = JSON.parse(atob(await wrapReaderKey(reader.privateKey, key)));
    const b = JSON.parse(atob(await wrapReaderKey(reader.privateKey, key)));
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
  });

  test("rejects tampered, malformed and unknown copies", async () => {
    const reader = await generateReaderKey();
    const key = await deriveWrappingKey(prf(4));
    const parsed = JSON.parse(atob(await wrapReaderKey(reader.privateKey, key)));
    const ct = Uint8Array.from(atob(parsed.ct), (c) => c.charCodeAt(0));
    ct[0] ^= 1;
    const tampered = btoa(JSON.stringify({ ...parsed, ct: btoa(String.fromCharCode(...ct)) }));
    await expect(unwrapReaderKey(tampered, key)).rejects.toThrow();
    await expect(unwrapReaderKey("not base64 json", key)).rejects.toThrow("Malformed");
    await expect(unwrapReaderKey(btoa(JSON.stringify({ ...parsed, v: 2 })), key)).rejects.toThrow(
      "Unsupported"
    );
  });

  test("rejects a PRF output that is not 32 bytes", async () => {
    await expect(deriveWrappingKey(new Uint8Array(16).buffer)).rejects.toThrow("32 bytes");
    await expect(deriveWrappingKey(null)).rejects.toThrow("32 bytes");
  });

  test("exports the public key as raw 32-byte base64", async () => {
    const reader = await generateReaderKey();
    const raw = atob(await exportReaderPublicKey(reader.publicKey));
    expect(raw.length).toBe(32);
  });
});
