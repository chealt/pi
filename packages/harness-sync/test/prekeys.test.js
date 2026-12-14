import { describe, expect, test } from "bun:test";
import {
  createMemorySyncServer,
  createSyncClient,
  validateFetchedPrekeyBundle,
  validatePrekeyBundle,
} from "../index.js";

const BASE = "https://sync.test/v1/prekeys";
const TOKEN = "secret";

const bundle = (deviceId = "d1", count = 2) => ({
  deviceId,
  identityKey: "aWRlbnRpdHk=",
  signedPrekey: { id: "sp1", key: "c2lnbmVk", signature: "c2ln" },
  oneTimePrekeys: Array.from({ length: count }, (_, n) => ({ id: `otk${n}`, key: `k${n}` })),
});

const setup = () => {
  const server = createMemorySyncServer({ token: TOKEN });
  const call = (path, { method = "GET", body, token = TOKEN } = {}) =>
    server.fetch(
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    );
  const publish = (user, b, options) =>
    call(`/${user}/devices/${b.deviceId}`, { method: "PUT", body: b, ...options });
  const fetchBundles = async (user) => {
    const response = await call(`/${user}`);
    return { status: response.status, body: await response.json() };
  };
  return { server, call, publish, fetchBundles };
};

describe("prekey protocol validators", () => {
  test("accepts a valid bundle", () => {
    expect(validatePrekeyBundle(bundle())).toBeUndefined();
  });

  test("rejects malformed bundles", () => {
    expect(validatePrekeyBundle(null)).toBeString();
    expect(validatePrekeyBundle({ ...bundle(), deviceId: "a/b" })).toBeString();
    expect(validatePrekeyBundle({ ...bundle(), identityKey: "" })).toBeString();
    expect(
      validatePrekeyBundle({ ...bundle(), signedPrekey: { id: "sp1", key: "k" } })
    ).toBeString();
    expect(validatePrekeyBundle({ ...bundle(), oneTimePrekeys: [{ id: "x" }] })).toBeString();
    expect(
      validatePrekeyBundle({
        ...bundle(),
        oneTimePrekeys: [
          { id: "x", key: "a" },
          { id: "x", key: "b" },
        ],
      })
    ).toBeString();
  });

  test("a fetched bundle holds at most one one-time prekey", () => {
    const { oneTimePrekeys, ...rest } = bundle();
    expect(validateFetchedPrekeyBundle(rest)).toBeUndefined();
    expect(
      validateFetchedPrekeyBundle({ ...rest, oneTimePrekey: oneTimePrekeys[0] })
    ).toBeUndefined();
    expect(validateFetchedPrekeyBundle({ ...rest, oneTimePrekeys })).toBeString();
  });
});

describe("memory server prekeys", () => {
  test("publishes and fetches a bundle", async () => {
    const { publish, fetchBundles } = setup();
    const response = await publish("alice", bundle());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deviceId: "d1", oneTimePrekeys: 2 });

    const { status, body } = await fetchBundles("alice");
    expect(status).toBe(200);
    expect(body.userId).toBe("alice");
    expect(body.bundles).toEqual([
      {
        deviceId: "d1",
        identityKey: "aWRlbnRpdHk=",
        signedPrekey: { id: "sp1", key: "c2lnbmVk", signature: "c2ln" },
        oneTimePrekey: { id: "otk0", key: "k0" },
      },
    ]);
    for (const fetched of body.bundles) {
      expect(validateFetchedPrekeyBundle(fetched)).toBeUndefined();
    }
  });

  test("consumes one-time prekeys and falls back to none when exhausted", async () => {
    const { server, publish, fetchBundles } = setup();
    await publish("alice", bundle("d1", 2));
    expect((await fetchBundles("alice")).body.bundles[0].oneTimePrekey.id).toBe("otk0");
    expect(server.prekeys.get("alice").get("d1").oneTimePrekeys).toEqual([
      { id: "otk1", key: "k1" },
    ]);
    expect((await fetchBundles("alice")).body.bundles[0].oneTimePrekey.id).toBe("otk1");
    const exhausted = await fetchBundles("alice");
    expect(exhausted.status).toBe(200);
    expect(exhausted.body.bundles[0]).not.toHaveProperty("oneTimePrekey");
    expect(exhausted.body.bundles[0].signedPrekey.id).toBe("sp1");
  });

  test("returns one bundle per device", async () => {
    const { publish, fetchBundles } = setup();
    await publish("alice", bundle("d1"));
    await publish("alice", bundle("d2"));
    const { body } = await fetchBundles("alice");
    expect(body.bundles.map((b) => b.deviceId)).toEqual(["d1", "d2"]);
  });

  test("404 for an unknown user, 400 for invalid bundles", async () => {
    const { call, publish, fetchBundles } = setup();
    expect((await fetchBundles("bob")).status).toBe(404);
    expect((await publish("alice", { ...bundle(), identityKey: 5 })).status).toBe(400);
    const mismatch = await call("/alice/devices/d2", { method: "PUT", body: bundle("d1") });
    expect(mismatch.status).toBe(400);
  });

  test("rejects unauthenticated publish and fetch", async () => {
    const { call, publish } = setup();
    expect((await publish("alice", bundle(), { token: null })).status).toBe(401);
    expect((await publish("alice", bundle(), { token: "wrong" })).status).toBe(401);
    expect((await call("/alice", { token: "wrong" })).status).toBe(401);
  });
});

describe("sync client prekeys", () => {
  const clientFor = ({ userId = "alice", token = TOKEN } = {}) => {
    const server = createMemorySyncServer({ token: TOKEN });
    const fetch = (url, init) => server.fetch(new Request(url, init));
    return createSyncClient({
      url: "https://sync.test",
      token,
      userId: userId ?? undefined,
      fetch,
    });
  };

  test("uploads, then fetches bundles for all of the owner's devices", async () => {
    const client = clientFor();
    expect(await client.uploadPrekeys(bundle("d1", 2))).toEqual({
      deviceId: "d1",
      oneTimePrekeys: 2,
    });
    await client.uploadPrekeys(bundle("d2", 1));
    const bundles = await client.fetchPrekeyBundles();
    expect(bundles.map(({ deviceId }) => deviceId).toSorted()).toEqual(["d1", "d2"]);
    const d1 = bundles.find(({ deviceId }) => deviceId === "d1");
    expect(d1).toEqual({
      deviceId: "d1",
      identityKey: bundle().identityKey,
      signedPrekey: bundle().signedPrekey,
      oneTimePrekey: { id: "otk0", key: "k0" },
    });
  });

  test("uses up one-time prekeys and keeps returning the signed prekey", async () => {
    const client = clientFor();
    await client.uploadPrekeys(bundle("d1", 2));
    const ids = [];
    for (let n = 0; n < 4; n += 1) {
      const [only] = await client.fetchPrekeyBundles();
      expect(only.signedPrekey).toEqual(bundle().signedPrekey);
      ids.push(only.oneTimePrekey?.id);
    }
    expect(ids).toEqual(["otk0", "otk1", undefined, undefined]);
  });

  test("fetches another user's bundles and returns [] for an unknown user", async () => {
    const client = clientFor();
    await client.uploadPrekeys({ ...bundle("b1", 1), userId: "bob" });
    expect(await client.fetchPrekeyBundles()).toEqual([]);
    expect((await client.fetchPrekeyBundles("bob")).map(({ deviceId }) => deviceId)).toEqual([
      "b1",
    ]);
  });

  test("rejects invalid input and a refused token", async () => {
    const client = clientFor();
    await expect(client.uploadPrekeys({ ...bundle(), identityKey: "" })).rejects.toThrow(
      "identityKey"
    );
    await expect(clientFor({ userId: null }).fetchPrekeyBundles()).rejects.toThrow("userId");
    await expect(clientFor({ token: "wrong" }).uploadPrekeys(bundle())).rejects.toMatchObject({
      code: "auth",
    });
  });
});

describe("libsignal bundle fields", () => {
  const kyberPrekey = { id: "1", key: "a3liZXI=", signature: "c2ln" };

  test("validates registrationId and kyberPrekey", () => {
    expect(validatePrekeyBundle({ ...bundle(), registrationId: 7, kyberPrekey })).toBeUndefined();
    expect(validatePrekeyBundle({ ...bundle(), registrationId: 0 })).toBe("invalid registrationId");
    expect(validatePrekeyBundle({ ...bundle(), kyberPrekey: { id: "1", key: "k" } })).toContain(
      "invalid kyberPrekey"
    );
  });

  test("returns them with every fetch, reusing the Kyber prekey", async () => {
    const { publish, fetchBundles } = setup();
    await publish("alice", { ...bundle("d1", 1), registrationId: 7, kyberPrekey });
    for (const oneTime of [true, false]) {
      const { body } = await fetchBundles("alice");
      expect(body.bundles[0]).toMatchObject({ registrationId: 7, kyberPrekey });
      expect("oneTimePrekey" in body.bundles[0]).toBe(oneTime);
    }
  });
});

describe("prekey status", () => {
  test("lists the device's one-time prekeys left", async () => {
    const { server } = setup();
    const client = createSyncClient({
      url: "https://sync.test",
      token: TOKEN,
      userId: "alice",
      fetch: (url, init) => server.fetch(new Request(url, init)),
    });
    expect(await client.prekeyStatus({ deviceId: "d1" })).toBeUndefined();
    await client.uploadPrekeys(bundle("d1", 3));
    await client.fetchPrekeyBundles("alice");
    expect(await client.prekeyStatus({ deviceId: "d1" })).toEqual({
      deviceId: "d1",
      oneTimePrekeyIds: ["otk1", "otk2"],
    });
  });
});
