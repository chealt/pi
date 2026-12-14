import { describe, expect, test } from "bun:test";
import {
  clearReaderKey,
  createReaderKey,
  loadReaderKey,
  unlockReaderKey,
} from "../src/scripts/reader-key.js";
import {
  deriveWrappingKey,
  generateReaderKey,
  unwrapReaderKey,
  wrapReaderKey,
} from "../src/scripts/reader-wrap.js";

const prf = (fill) => new Uint8Array(32).fill(fill).buffer;

const memoryStore = () => {
  let value;
  return {
    get: async () => value,
    set: async (next) => {
      value = next;
    },
    clear: async () => {
      value = undefined;
    },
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

const shared = async (privateKey, publicKey) =>
  new Uint8Array(
    await crypto.subtle.deriveBits({ name: "X25519", public: publicKey }, privateKey, 256)
  );

describe("reader-key", () => {
  test("unlocks this passkey's copy into a kept, non-extractable key", async () => {
    const reader = await generateReaderKey();
    const wrappedKey = await wrapReaderKey(reader.privateKey, await deriveWrappingKey(prf(3)));
    const { calls, fetch } = api(200, {
      userId: "alice",
      publicKey: "x",
      wrappedKey,
    });
    const store = memoryStore();

    const key = await unlockReaderKey({
      userId: "alice",
      prfOutput: prf(3),
      fetch,
      store,
    });
    expect(calls).toEqual(["/api/v1/reader-key/alice"]);
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("pkcs8", key)).rejects.toThrow();

    const kept = await loadReaderKey("alice", store);
    const peer = await generateReaderKey();
    expect(await shared(kept, peer.publicKey)).toEqual(
      await shared(reader.privateKey, peer.publicKey)
    );
    expect(await loadReaderKey("bob", store)).toBeNull();

    await clearReaderKey(store);
    expect(await loadReaderKey("alice", store)).toBeNull();
  });

  test("returns null without a reader key or a copy for this passkey", async () => {
    const store = memoryStore();
    await store.set({ userId: "alice", privateKey: "stale" });
    const none = api(404, { error: "No reader key" });
    expect(
      await unlockReaderKey({
        userId: "alice",
        prfOutput: prf(1),
        ...none,
        store,
      })
    ).toBeNull();
    expect(await loadReaderKey("alice", store)).toBeNull();

    const noCopy = api(200, { userId: "alice", publicKey: "x" });
    expect(
      await unlockReaderKey({
        userId: "alice",
        prfOutput: prf(1),
        ...noCopy,
        store,
      })
    ).toBeNull();
  });

  test("throws on a wrong PRF output or a failed request", async () => {
    const reader = await generateReaderKey();
    const wrappedKey = await wrapReaderKey(reader.privateKey, await deriveWrappingKey(prf(3)));
    const store = memoryStore();
    const ok = api(200, { wrappedKey });
    await expect(
      unlockReaderKey({
        userId: "alice",
        prfOutput: prf(4),
        fetch: ok.fetch,
        store,
      })
    ).rejects.toThrow();
    expect(await loadReaderKey("alice", store)).toBeNull();

    const failed = api(503, {});
    await expect(
      unlockReaderKey({
        userId: "alice",
        prfOutput: prf(3),
        fetch: failed.fetch,
        store,
      })
    ).rejects.toThrow("503");
  });

  test("creates and uploads a reader key when the account has none", async () => {
    const calls = [];
    const fetch = async (url, init = {}) => {
      calls.push({ url, method: init.method ?? "GET", body: init.body });
      return init.method === "PUT"
        ? new Response(JSON.stringify({ userId: "alice", stored: 1 }), {
            status: 200,
          })
        : new Response(JSON.stringify({ error: "No reader key" }), {
            status: 404,
          });
    };
    const store = memoryStore();

    const key = await unlockReaderKey({
      userId: "alice",
      prfOutput: prf(5),
      credentialId: "cred-1",
      fetch,
      store,
    });
    expect(calls.map(({ url, method }) => `${method} ${url}`)).toEqual([
      "GET /api/v1/reader-key/alice",
      "PUT /api/v1/reader-key/alice",
    ]);
    expect(key.extractable).toBe(false);
    expect(await loadReaderKey("alice", store)).toBe(key);

    const { publicKey, wrappedKeys } = JSON.parse(calls[1].body);
    expect(Object.keys(wrappedKeys)).toEqual(["cred-1"]);
    const unwrapped = await unwrapReaderKey(wrappedKeys["cred-1"], await deriveWrappingKey(prf(5)));
    const raw = Uint8Array.from(atob(publicKey), (c) => c.charCodeAt(0));
    const published = await crypto.subtle.importKey("raw", raw, { name: "X25519" }, true, []);
    const peer = await generateReaderKey();
    expect(await shared(unwrapped, peer.publicKey)).toEqual(
      await shared(peer.privateKey, published)
    );
    expect(await shared(key, peer.publicKey)).toEqual(await shared(unwrapped, peer.publicKey));
  });

  test("doesn't replace an existing key without a copy for this passkey", async () => {
    const { calls, fetch } = api(200, { userId: "alice", publicKey: "x" });
    const result = await unlockReaderKey({
      userId: "alice",
      prfOutput: prf(5),
      credentialId: "cred-2",
      fetch,
      store: memoryStore(),
    });
    expect(result).toBeNull();
    expect(calls).toEqual(["/api/v1/reader-key/alice"]);
  });

  test("throws and keeps nothing when the upload fails", async () => {
    const store = memoryStore();
    const fetch = async () => new Response("{}", { status: 403 });
    await expect(
      createReaderKey({
        userId: "alice",
        prfOutput: prf(5),
        credentialId: "c",
        fetch,
        store,
      })
    ).rejects.toThrow("403");
    expect(await loadReaderKey("alice", store)).toBeNull();
  });
});
