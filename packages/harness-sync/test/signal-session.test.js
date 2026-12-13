import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDeviceKeys } from "../src/device-keys.js";
import { createSignalDevice } from "../src/signal-session.js";

const device = (userId, deviceId, statePath) =>
  createSignalDevice({ keys: generateDeviceKeys({ preKeyCount: 3 }), userId, deviceId, statePath });

const text = (bytes) => Buffer.from(bytes).toString("utf8");

/**
 * The error `promise` rejects with. `expect(promise).rejects` never settles
 * for libsignal's native promises under bun test, so await it directly.
 */
const rejection = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection");
};

describe("createSignalDevice", () => {
  test("two devices exchange messages in both directions", async () => {
    const alice = device("alice", 1);
    const bob = device("bob", 1);
    await alice.startSession(bob.bundle());

    const first = await alice.encrypt(bob.address, Buffer.from("content key 1"));
    expect(text(await bob.decrypt(alice.address, first))).toBe("content key 1");
    const reply = await bob.encrypt(alice.address, Buffer.from("content key 2"));
    expect(text(await alice.decrypt(bob.address, reply))).toBe("content key 2");
    const next = await alice.encrypt(bob.address, Buffer.from("content key 3"));
    expect(text(await bob.decrypt(alice.address, next))).toBe("content key 3");
  });

  test("uses up the one-time prekey a session started from", async () => {
    const alice = device("alice", 1);
    const bob = device("bob", 1);
    const bundle = bob.bundle();
    expect(bundle.oneTimePrekey.id).toBe("1");
    await alice.startSession(bundle);
    await bob.decrypt(alice.address, await alice.encrypt(bob.address, Buffer.from("hi")));
    expect(bob.bundle().oneTimePrekey.id).toBe("2");
  });

  test("a tampered message fails", async () => {
    const alice = device("alice", 1);
    const bob = device("bob", 1);
    await alice.startSession(bob.bundle());
    const message = await alice.encrypt(bob.address, Buffer.from("secret"));
    const body = Buffer.from(message.body, "base64");
    body[body.length - 12] ^= 1;
    expect(
      await rejection(bob.decrypt(alice.address, { ...message, body: body.toString("base64") }))
    ).toBeInstanceOf(Error);
  });

  test("the wrong recipient cannot decrypt", async () => {
    const alice = device("alice", 1);
    const bob = device("bob", 1);
    const eve = device("eve", 1);
    await alice.startSession(bob.bundle());
    const message = await alice.encrypt(bob.address, Buffer.from("secret"));
    expect(await rejection(eve.decrypt(alice.address, message))).toBeInstanceOf(Error);
  });

  test("refuses a changed identity key for a known device", async () => {
    const alice = device("alice", 1);
    const bob = device("bob", 1);
    await alice.startSession(bob.bundle());
    const impostor = device("bob", 1);
    expect((await rejection(alice.startSession(impostor.bundle()))).message).toMatch(
      /untrusted identity/i
    );
  });

  test("keeps sessions across a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "signal-"));
    try {
      const aliceKeys = generateDeviceKeys({ preKeyCount: 2 });
      const bobKeys = generateDeviceKeys({ preKeyCount: 2 });
      const open = (keys, userId) =>
        createSignalDevice({ keys, userId, deviceId: 1, statePath: join(dir, `${userId}.json`) });
      const alice = open(aliceKeys, "alice");
      const bob = open(bobKeys, "bob");
      await alice.startSession(bob.bundle());
      await bob.decrypt(alice.address, await alice.encrypt(bob.address, Buffer.from("one")));
      expect(statSync(join(dir, "bob.json")).mode & 0o777).toBe(0o600);

      const aliceAgain = open(aliceKeys, "alice");
      const bobAgain = open(bobKeys, "bob");
      const message = await aliceAgain.encrypt(bob.address, Buffer.from("two"));
      expect(text(await bobAgain.decrypt(alice.address, message))).toBe("two");
      expect(bobAgain.bundle().oneTimePrekey.id).toBe("2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
