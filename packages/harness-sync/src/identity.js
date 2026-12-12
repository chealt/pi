import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Where this device's identity keys are stored, under the agent dir, next to the sync credentials. */
const IDENTITY_PATH = "harness/identity.json";

const generateKeyPair = (type) => {
  const { publicKey, privateKey } = generateKeyPairSync(type, {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { publicKey, privateKey };
};

/** A fresh device identity: an Ed25519 signing pair and an X25519 key agreement pair, as PEM. */
const generateIdentity = () => ({
  version: 1,
  signing: generateKeyPair("ed25519"),
  encryption: generateKeyPair("x25519"),
});

const isIdentity = (value) =>
  value?.version === 1 &&
  typeof value.signing?.publicKey === "string" &&
  typeof value.signing?.privateKey === "string" &&
  typeof value.encryption?.publicKey === "string" &&
  typeof value.encryption?.privateKey === "string";

/**
 * This device's identity keys, read from `IDENTITY_PATH` under `agentDir`, or
 * generated and saved there (owner-only) on first use.
 */
const loadOrCreateIdentity = ({ agentDir }) => {
  const path = join(agentDir, IDENTITY_PATH);
  try {
    const saved = JSON.parse(readFileSync(path, "utf8"));
    if (isIdentity(saved)) {
      return saved;
    }
  } catch (error) {
    if (error?.code !== "ENOENT" && !(error instanceof SyntaxError)) {
      throw error;
    }
  }
  const identity = generateIdentity();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 });
  return identity;
};

export { IDENTITY_PATH, generateIdentity, loadOrCreateIdentity };
