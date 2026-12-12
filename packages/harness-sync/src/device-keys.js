import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PrivateKey, PreKeyRecord, SignedPreKeyRecord } from "@signalapp/libsignal-client";

/** Where the device's Signal identity and prekeys live, under the agent dir. */
const DEVICE_KEYS_PATH = "harness/device-keys.json";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");

/** Generates an identity key pair, registration id, signed prekey and one-time prekeys. */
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
  const preKeys = Array.from({ length: preKeyCount }, (_, index) => {
    const key = PrivateKey.generate();
    return {
      id: index + 1,
      record: b64(PreKeyRecord.new(index + 1, key.getPublicKey(), key).serialize()),
    };
  });
  return {
    version: 1,
    registrationId,
    identityKey: {
      publicKey: b64(identity.getPublicKey().serialize()),
      privateKey: b64(identity.serialize()),
    },
    signedPreKey: { id: 1, record: b64(signed.serialize()) },
    preKeys,
  };
};

/** Loads the device keys from the agent dir, generating and persisting them (mode 0600) when missing. */
const loadOrCreateDeviceKeys = (agentDir, options) => {
  const path = join(agentDir, DEVICE_KEYS_PATH);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    const keys = generateDeviceKeys(options);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
    chmodSync(path, 0o600);
    return keys;
  }
};

export { DEVICE_KEYS_PATH, generateDeviceKeys, loadOrCreateDeviceKeys };
