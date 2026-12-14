import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  KEMKeyPair,
  KyberPreKeyRecord,
  PrivateKey,
  PreKeyRecord,
  SignedPreKeyRecord,
} from "@signalapp/libsignal-client";

/** Where the device's Signal identity and prekeys live, under the agent dir. */
const DEVICE_KEYS_PATH = "harness/device-keys.json";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");

/** A last-resort Kyber (PQXDH) prekey signed by `identity`, which libsignal bundles require. */
const generateKyberPreKey = (identity, now = Date.now()) => {
  const pair = KEMKeyPair.generate();
  const record = KyberPreKeyRecord.new(
    1,
    now,
    pair,
    identity.sign(pair.getPublicKey().serialize())
  );
  return { id: 1, record: b64(record.serialize()) };
};

/** `count` one-time prekeys with ids from `firstId`, as `{ id, record }` (base64). */
const generatePreKeys = (count, firstId = 1) =>
  Array.from({ length: count }, (_, index) => {
    const id = firstId + index;
    const key = PrivateKey.generate();
    return { id, record: b64(PreKeyRecord.new(id, key.getPublicKey(), key).serialize()) };
  });

/**
 * Generates an identity key pair, registration id, signed prekey, last-resort
 * Kyber prekey and one-time prekeys.
 */
const generateDeviceKeys = ({ preKeyCount = 100, now = Date.now() } = {}) => {
  const identity = PrivateKey.generate();
  const registrationId = 1 + Math.floor(Math.random() * 16380);
  const signedKey = PrivateKey.generate();
  const signedPub = signedKey.getPublicKey();
  const signed = SignedPreKeyRecord.new(
    1,
    now,
    signedPub,
    signedKey,
    identity.sign(signedPub.serialize())
  );
  const preKeys = generatePreKeys(preKeyCount);
  return {
    version: 1,
    registrationId,
    identityKey: {
      publicKey: b64(identity.getPublicKey().serialize()),
      privateKey: b64(identity.serialize()),
    },
    signedPreKey: { id: 1, record: b64(signed.serialize()) },
    kyberPreKey: generateKyberPreKey(identity, now),
    preKeys,
  };
};

const saveDeviceKeys = (path, keys) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
};

/**
 * Loads the device keys from the agent dir, generating and persisting them
 * (mode 0600) when missing. Keys saved before the Kyber prekey existed get
 * one added.
 */
const loadOrCreateDeviceKeys = (agentDir, options) => {
  const path = join(agentDir, DEVICE_KEYS_PATH);
  let keys;
  try {
    keys = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    keys = generateDeviceKeys(options);
    saveDeviceKeys(path, keys);
    return keys;
  }
  if (keys.kyberPreKey === undefined) {
    const identity = PrivateKey.deserialize(Buffer.from(keys.identityKey.privateKey, "base64"));
    keys = { ...keys, kyberPreKey: generateKyberPreKey(identity, options?.now) };
    saveDeviceKeys(path, keys);
  }
  return keys;
};

export {
  DEVICE_KEYS_PATH,
  generateDeviceKeys,
  generatePreKeys,
  loadOrCreateDeviceKeys,
  saveDeviceKeys,
};
