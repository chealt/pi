// Minimal Signal-style end-to-end encryption for a user's own devices.
//
// Each device holds an identity: an X25519 identity key, an X25519 signed
// prekey and an Ed25519 signing key that signs the prekey. A device publishes
// a prekey bundle (public halves only). The sender runs X3DH against every
// recipient bundle with a fresh ephemeral key, derives a chain key with HKDF,
// steps a symmetric ratchet to get a message key and uses it (AES-256-GCM) to
// wrap a random content key. The payload itself is encrypted once with the
// content key. Uses node:crypto only.
import {
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  sign,
  verify,
} from "node:crypto";

const VERSION = 1;
const INFO = Buffer.from("chealt-harness-sync-x3dh-v1");

const b64 = (buf) => Buffer.from(buf).toString("base64");
const unb64 = (s) => Buffer.from(s, "base64");
const exportPublic = (key) => b64(key.export({ type: "spki", format: "der" }));
const importPublic = (s) => createPublicKey({ key: unb64(s), format: "der", type: "spki" });
const exportPrivate = (key) => b64(key.export({ type: "pkcs8", format: "der" }));
const importPrivate = (s) => createPrivateKey({ key: unb64(s), format: "der", type: "pkcs8" });

/** Create a device identity. All keys are serialisable base64 DER strings. */
const createIdentity = (deviceId) => {
  if (!deviceId) {
    throw new Error("deviceId is required");
  }
  const ik = generateKeyPairSync("x25519");
  const spk = generateKeyPairSync("x25519");
  const sig = generateKeyPairSync("ed25519");
  const signedPreKey = exportPublic(spk.publicKey);
  return {
    deviceId,
    identityKey: { public: exportPublic(ik.publicKey), private: exportPrivate(ik.privateKey) },
    signedPreKey: { public: signedPreKey, private: exportPrivate(spk.privateKey) },
    signingKey: { public: exportPublic(sig.publicKey), private: exportPrivate(sig.privateKey) },
    signature: b64(sign(null, unb64(signedPreKey), sig.privateKey)),
  };
};

/** The public prekey bundle a device publishes for others to encrypt to. */
const prekeyBundle = (identity) => {
  return {
    deviceId: identity.deviceId,
    identityKey: identity.identityKey.public,
    signedPreKey: identity.signedPreKey.public,
    signingKey: identity.signingKey.public,
    signature: identity.signature,
  };
};

const verifyBundle = (bundle) => {
  const ok = verify(
    null,
    unb64(bundle.signedPreKey),
    importPublic(bundle.signingKey),
    unb64(bundle.signature)
  );
  if (!ok) {
    throw new Error(`invalid prekey signature for device ${bundle.deviceId}`);
  }
};

const dh = (privateKey, publicKey) => diffieHellman({ privateKey, publicKey });

const rootKey = (dh1, dh2, dh3) => {
  const ikm = Buffer.concat([Buffer.alloc(32, 0xff), dh1, dh2, dh3]);
  return Buffer.from(hkdfSync("sha256", ikm, Buffer.alloc(32), INFO, 32));
};

// Symmetric-key ratchet step: chain key -> (message key, next chain key).
const ratchetStep = (chainKey) => {
  const messageKey = createHmac("sha256", chainKey)
    .update(Buffer.from([1]))
    .digest();
  const nextChainKey = createHmac("sha256", chainKey)
    .update(Buffer.from([2]))
    .digest();
  return { messageKey, nextChainKey };
};

const seal = (key, plaintext, aad) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv: b64(iv), ciphertext: b64(ct), tag: b64(cipher.getAuthTag()) };
};

const open = (key, box, aad) => {
  const decipher = createDecipheriv("aes-256-gcm", key, unb64(box.iv));
  decipher.setAAD(aad);
  decipher.setAuthTag(unb64(box.tag));
  return Buffer.concat([decipher.update(unb64(box.ciphertext)), decipher.final()]);
};

const headerAad = (env) => Buffer.from(JSON.stringify([env.v, env.sender, env.ephemeralKey]));
const recipientAad = (env, deviceId) =>
  Buffer.concat([headerAad(env), Buffer.from(`|${deviceId}`)]);

/**
 * Encrypt plaintext (string or Buffer) for every device bundle.
 * options.sender is the sending device identity; a throwaway one is used if omitted.
 */
const encryptForDevices = (plaintext, bundles, options = {}) => {
  if (!Array.isArray(bundles) || bundles.length === 0) {
    throw new Error("at least one recipient bundle is required");
  }
  const sender = options.sender ?? createIdentity("anonymous");
  const senderIk = importPrivate(sender.identityKey.private);
  const ek = generateKeyPairSync("x25519");
  const envelope = {
    v: VERSION,
    sender: { deviceId: sender.deviceId, identityKey: sender.identityKey.public },
    ephemeralKey: exportPublic(ek.publicKey),
  };
  const contentKey = randomBytes(32);
  const body = seal(contentKey, Buffer.from(plaintext), headerAad(envelope));
  envelope.recipients = bundles.map((bundle) => {
    verifyBundle(bundle);
    const ikB = importPublic(bundle.identityKey);
    const spkB = importPublic(bundle.signedPreKey);
    const rk = rootKey(dh(senderIk, spkB), dh(ek.privateKey, ikB), dh(ek.privateKey, spkB));
    const { messageKey } = ratchetStep(rk);
    return {
      deviceId: bundle.deviceId,
      ...seal(messageKey, contentKey, recipientAad(envelope, bundle.deviceId)),
    };
  });
  envelope.body = body;
  return envelope;
};

/** Decrypt an envelope with the recipient device identity. Returns a Buffer. */
const decrypt = (envelope, identity) => {
  if (envelope?.v !== VERSION) {
    throw new Error("unsupported envelope version");
  }
  const entry = envelope.recipients?.find((r) => r.deviceId === identity.deviceId);
  if (!entry) {
    throw new Error(`envelope not addressed to device ${identity.deviceId}`);
  }
  const ikA = importPublic(envelope.sender.identityKey);
  const ekA = importPublic(envelope.ephemeralKey);
  const ikB = importPrivate(identity.identityKey.private);
  const spkB = importPrivate(identity.signedPreKey.private);
  const rk = rootKey(dh(spkB, ikA), dh(ikB, ekA), dh(spkB, ekA));
  const { messageKey } = ratchetStep(rk);
  const header = {
    v: envelope.v,
    sender: envelope.sender,
    ephemeralKey: envelope.ephemeralKey,
  };
  const contentKey = open(messageKey, entry, recipientAad(header, identity.deviceId));
  return open(contentKey, envelope.body, headerAad(header));
};

export { createIdentity, decrypt, encryptForDevices, prekeyBundle, ratchetStep };
