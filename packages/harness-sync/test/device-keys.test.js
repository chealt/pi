import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  KyberPreKeyRecord,
  PreKeyRecord,
  PublicKey,
  SignedPreKeyRecord,
} from "@signalapp/libsignal-client";
import {
  DEVICE_KEYS_PATH,
  generateDeviceKeys,
  loadOrCreateDeviceKeys,
} from "../src/device-keys.js";

test("generates a valid identity, signed prekey and one-time prekeys", () => {
  const keys = generateDeviceKeys({ preKeyCount: 3 });
  expect(keys.registrationId).toBeGreaterThan(0);
  const identity = PublicKey.deserialize(Buffer.from(keys.identityKey.publicKey, "base64"));
  const signed = SignedPreKeyRecord.deserialize(Buffer.from(keys.signedPreKey.record, "base64"));
  expect(identity.verify(signed.publicKey().serialize(), signed.signature())).toBe(true);
  expect(
    keys.preKeys.map((k) => PreKeyRecord.deserialize(Buffer.from(k.record, "base64")).id())
  ).toEqual([1, 2, 3]);
});

test("persists keys once and reuses them", () => {
  const dir = mkdtempSync(join(tmpdir(), "keys-"));
  const first = loadOrCreateDeviceKeys(dir, { preKeyCount: 2 });
  expect(statSync(join(dir, DEVICE_KEYS_PATH)).mode & 0o777).toBe(0o600);
  expect(loadOrCreateDeviceKeys(dir, { preKeyCount: 2 })).toEqual(first);
});

test("adds a signed Kyber prekey, also to keys saved without one", () => {
  const keys = generateDeviceKeys({ preKeyCount: 1 });
  const identity = PublicKey.deserialize(Buffer.from(keys.identityKey.publicKey, "base64"));
  const kyber = KyberPreKeyRecord.deserialize(Buffer.from(keys.kyberPreKey.record, "base64"));
  expect(identity.verify(kyber.publicKey().serialize(), kyber.signature())).toBe(true);

  const dir = mkdtempSync(join(tmpdir(), "keys-"));
  const { kyberPreKey: _, ...old } = keys;
  mkdirSync(join(dir, "harness"), { recursive: true });
  writeFileSync(join(dir, DEVICE_KEYS_PATH), JSON.stringify(old));
  const upgraded = loadOrCreateDeviceKeys(dir);
  expect(upgraded.identityKey).toEqual(keys.identityKey);
  expect(upgraded.kyberPreKey.id).toBe(1);
  expect(loadOrCreateDeviceKeys(dir)).toEqual(upgraded);
});
