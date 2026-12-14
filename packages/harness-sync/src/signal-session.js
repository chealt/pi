// 1:1 Signal sessions between devices, on @signalapp/libsignal-client (see
// docs/architecture.md, "End-to-end encryption and sharing"). A device wraps
// its keys from device-keys.js in libsignal's stores, publishes a prekey
// bundle (public keys only), starts sessions from other devices' bundles and
// encrypts and decrypts messages over them. No network: callers move bundles
// and messages.
import { readFileSync, writeFileSync } from "node:fs";
import {
  CiphertextMessageType,
  IdentityChange,
  IdentityKeyStore,
  KEMPublicKey,
  KyberPreKeyRecord,
  KyberPreKeyStore,
  PreKeyBundle,
  PreKeyRecord,
  PreKeySignalMessage,
  PreKeyStore,
  PrivateKey,
  ProtocolAddress,
  PublicKey,
  SenderKeyDistributionMessage,
  SenderKeyRecord,
  SenderKeyStore,
  SessionRecord,
  SessionStore,
  SignalMessage,
  SignedPreKeyRecord,
  SignedPreKeyStore,
  groupDecrypt,
  groupEncrypt,
  processPreKeyBundle,
  processSenderKeyDistributionMessage,
  signalDecrypt,
  signalDecryptPreKey,
  signalEncrypt,
} from "@signalapp/libsignal-client";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const unb64 = (text) => Buffer.from(text, "base64");
const addressKey = (address) => `${address.name()}.${address.deviceId()}`;

/**
 * The device's mutable Signal state: sessions, the identities it trusts and
 * the one-time prekeys it has used up. Kept in memory and, with `path`, in a
 * JSON file (mode 0600) so sessions survive a restart.
 */
const createState = (path) => {
  let state = { sessions: {}, identities: {}, usedPreKeys: [], senderKeys: {} };
  if (path !== undefined) {
    try {
      state = { ...state, ...JSON.parse(readFileSync(path, "utf8")) };
    } catch {
      // No state yet.
    }
  }
  const save = () => {
    if (path !== undefined) {
      writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    }
  };
  return { state, save };
};

const createStores = (keys, { state, save }) => {
  const identity = PrivateKey.deserialize(unb64(keys.identityKey.privateKey));
  const preKeys = new Map(keys.preKeys.map(({ id, record }) => [id, record]));
  const kyberPreKeys = new Map([[keys.kyberPreKey.id, keys.kyberPreKey.record]]);

  class Sessions extends SessionStore {
    async saveSession(address, record) {
      state.sessions[addressKey(address)] = b64(record.serialize());
      save();
    }
    async getSession(address) {
      const record = state.sessions[addressKey(address)];
      return record === undefined ? null : SessionRecord.deserialize(unb64(record));
    }
    async getExistingSessions(addresses) {
      return addresses.map((address) => {
        const record = state.sessions[addressKey(address)];
        if (record === undefined) {
          throw new Error(`No session for ${addressKey(address)}`);
        }
        return SessionRecord.deserialize(unb64(record));
      });
    }
  }

  // Trust on first use: a device's identity key is pinned the first time it
  // is seen, and a different key for it afterwards is refused.
  class Identities extends IdentityKeyStore {
    async getIdentityKey() {
      return identity;
    }
    async getLocalRegistrationId() {
      return keys.registrationId;
    }
    async saveIdentity(address, key) {
      const previous = state.identities[addressKey(address)];
      const serialized = b64(key.serialize());
      state.identities[addressKey(address)] = serialized;
      save();
      return previous !== undefined && previous !== serialized
        ? IdentityChange.ReplacedExisting
        : IdentityChange.NewOrUnchanged;
    }
    async isTrustedIdentity(address, key) {
      const pinned = state.identities[addressKey(address)];
      return pinned === undefined || pinned === b64(key.serialize());
    }
    async getIdentity(address) {
      const pinned = state.identities[addressKey(address)];
      return pinned === undefined ? null : PublicKey.deserialize(unb64(pinned));
    }
  }

  class PreKeys extends PreKeyStore {
    async savePreKey(id, record) {
      preKeys.set(id, b64(record.serialize()));
    }
    async getPreKey(id) {
      const record = preKeys.get(id);
      if (record === undefined || state.usedPreKeys.includes(id)) {
        throw new Error(`Unknown or used one-time prekey ${id}`);
      }
      return PreKeyRecord.deserialize(unb64(record));
    }
    async removePreKey(id) {
      state.usedPreKeys.push(id);
      save();
    }
  }

  class SignedPreKeys extends SignedPreKeyStore {
    async saveSignedPreKey() {
      throw new Error("Signed prekeys come from the device keys");
    }
    async getSignedPreKey(id) {
      if (id !== keys.signedPreKey.id) {
        throw new Error(`Unknown signed prekey ${id}`);
      }
      return SignedPreKeyRecord.deserialize(unb64(keys.signedPreKey.record));
    }
  }

  // The Kyber prekey is a last-resort key: it is reused, never removed.
  class KyberPreKeys extends KyberPreKeyStore {
    async saveKyberPreKey(id, record) {
      kyberPreKeys.set(id, b64(record.serialize()));
    }
    async getKyberPreKey(id) {
      const record = kyberPreKeys.get(id);
      if (record === undefined) {
        throw new Error(`Unknown Kyber prekey ${id}`);
      }
      return KyberPreKeyRecord.deserialize(unb64(record));
    }
    async markKyberPreKeyUsed() {}
  }

  // Sender keys (group messaging), keyed by sender address and distribution id.
  const senderKeyId = (address, distributionId) => `${addressKey(address)}/${distributionId}`;
  class SenderKeys extends SenderKeyStore {
    async saveSenderKey(address, distributionId, record) {
      state.senderKeys[senderKeyId(address, distributionId)] = b64(record.serialize());
      save();
    }
    async getSenderKey(address, distributionId) {
      const record = state.senderKeys[senderKeyId(address, distributionId)];
      return record === undefined ? null : SenderKeyRecord.deserialize(unb64(record));
    }
  }

  return {
    sessions: new Sessions(),
    senderKeys: new SenderKeys(),
    identities: new Identities(),
    preKeys: new PreKeys(),
    signedPreKeys: new SignedPreKeys(),
    kyberPreKeys: new KyberPreKeys(),
    isUsed: (id) => state.usedPreKeys.includes(id),
  };
};

/**
 * A device's Signal endpoint. `keys` come from `loadOrCreateDeviceKeys`;
 * `userId` (the account id) and `deviceId` (1–127) form its Signal address;
 * `statePath` keeps sessions and pinned identities across restarts.
 *
 * - `bundle()`: the public prekey bundle to publish, with the next unused
 *   one-time prekey: `{ userId, deviceId, registrationId, identityKey,
 *   signedPrekey: { id, key, signature }, kyberPrekey: { id, key, signature },
 *   oneTimePrekey?: { id, key } }`, base64 keys and string ids, as in the
 *   sync protocol.
 * - `publishedBundle()`: the same with every unused one-time prekey, for
 *   `client.uploadPrekeys`.
 * - `hasSession({ userId, deviceId })`: whether a session exists.
 * - `startSession(bundle)`: start a session with another device from its
 *   bundle (X3DH/PQXDH). Refuses an identity key that differs from a pinned one.
 * - `encrypt({ userId, deviceId }, bytes)`: `{ type, body }` (base64), a
 *   prekey message until the other device has replied, then a Signal message.
 * - `decrypt({ userId, deviceId }, message)`: the plaintext bytes; a prekey
 *   message also starts the session on this side.
 * - `senderKeyDistribution(distributionId)`: this device's sender key for the
 *   group `distributionId` (a UUID), created on first use, as a base64
 *   `SenderKeyDistributionMessage` to send to members over 1:1 sessions.
 * - `processSenderKeyDistribution({ userId, deviceId }, distribution)`: accept
 *   a member's distribution message, so its group messages decrypt.
 * - `hasSenderKey({ userId, deviceId }, distributionId)`: whether one was accepted.
 * - `groupEncrypt(distributionId, bytes)`: one base64 sender-key message all
 *   members can decrypt. `groupDecrypt({ userId, deviceId }, body)`: its
 *   plaintext; each message decrypts once.
 */
const createSignalDevice = ({ keys, userId, deviceId, statePath }) => {
  if (keys.kyberPreKey === undefined) {
    throw new TypeError(
      "The device keys need a Kyber prekey (load them with loadOrCreateDeviceKeys)"
    );
  }
  const local = ProtocolAddress.new(userId, deviceId);
  const stores = createStores(keys, createState(statePath));
  const address = (peer) => ProtocolAddress.new(peer.userId, Number(peer.deviceId));

  const bundle = () => {
    const signed = SignedPreKeyRecord.deserialize(unb64(keys.signedPreKey.record));
    const kyber = KyberPreKeyRecord.deserialize(unb64(keys.kyberPreKey.record));
    const next = keys.preKeys.find(({ id }) => !stores.isUsed(id));
    const oneTime = next === undefined ? undefined : PreKeyRecord.deserialize(unb64(next.record));
    return {
      userId,
      deviceId: String(deviceId),
      registrationId: keys.registrationId,
      identityKey: keys.identityKey.publicKey,
      signedPrekey: {
        id: String(signed.id()),
        key: b64(signed.publicKey().serialize()),
        signature: b64(signed.signature()),
      },
      kyberPrekey: {
        id: String(kyber.id()),
        key: b64(kyber.publicKey().serialize()),
        signature: b64(kyber.signature()),
      },
      ...(oneTime === undefined
        ? {}
        : {
            oneTimePrekey: { id: String(oneTime.id()), key: b64(oneTime.publicKey().serialize()) },
          }),
    };
  };

  const startSession = async (peer) => {
    const prekeyBundle = PreKeyBundle.new(
      peer.registrationId,
      Number(peer.deviceId),
      peer.oneTimePrekey === undefined ? null : Number(peer.oneTimePrekey.id),
      peer.oneTimePrekey === undefined
        ? null
        : PublicKey.deserialize(unb64(peer.oneTimePrekey.key)),
      Number(peer.signedPrekey.id),
      PublicKey.deserialize(unb64(peer.signedPrekey.key)),
      unb64(peer.signedPrekey.signature),
      PublicKey.deserialize(unb64(peer.identityKey)),
      Number(peer.kyberPrekey.id),
      KEMPublicKey.deserialize(unb64(peer.kyberPrekey.key)),
      unb64(peer.kyberPrekey.signature)
    );
    await processPreKeyBundle(
      prekeyBundle,
      address(peer),
      local,
      stores.sessions,
      stores.identities
    );
  };

  const encrypt = async (peer, bytes) => {
    const message = await signalEncrypt(
      Buffer.from(bytes),
      address(peer),
      local,
      stores.sessions,
      stores.identities
    );
    return { type: message.type(), body: b64(message.serialize()) };
  };

  const decrypt = async (peer, { type, body }) => {
    const from = address(peer);
    if (type === CiphertextMessageType.PreKey) {
      return signalDecryptPreKey(
        PreKeySignalMessage.deserialize(unb64(body)),
        from,
        local,
        stores.sessions,
        stores.identities,
        stores.preKeys,
        stores.signedPreKeys,
        stores.kyberPreKeys
      );
    }
    if (type === CiphertextMessageType.Whisper) {
      return signalDecrypt(
        SignalMessage.deserialize(unb64(body)),
        from,
        local,
        stores.sessions,
        stores.identities
      );
    }
    throw new TypeError(`Unsupported Signal message type ${type}`);
  };

  /** Whether a session with `peer` exists, so `encrypt` needs no `startSession`. */
  const hasSession = async (peer) => {
    const record = await stores.sessions.getSession(address(peer));
    return record?.hasCurrentState() === true;
  };

  /** The bundle in the shape `client.uploadPrekeys` publishes: all unused one-time prekeys. */
  const publishedBundle = () => {
    const { userId: _, oneTimePrekey: __, ...rest } = bundle();
    const oneTimePrekeys = keys.preKeys
      .filter(({ id }) => !stores.isUsed(id))
      .map(({ id, record }) => ({
        id: String(id),
        key: b64(PreKeyRecord.deserialize(unb64(record)).publicKey().serialize()),
      }));
    return { ...rest, oneTimePrekeys };
  };

  const senderKeyDistribution = async (distributionId) => {
    const message = await SenderKeyDistributionMessage.create(
      local,
      distributionId,
      stores.senderKeys
    );
    return b64(message.serialize());
  };

  const processSenderKeyDistribution = (peer, distribution) =>
    processSenderKeyDistributionMessage(
      address(peer),
      SenderKeyDistributionMessage.deserialize(unb64(distribution)),
      stores.senderKeys
    );

  const hasSenderKey = async (peer, distributionId) =>
    (await stores.senderKeys.getSenderKey(address(peer), distributionId)) !== null;

  const encryptForGroup = async (distributionId, bytes) => {
    const message = await groupEncrypt(
      local,
      distributionId,
      stores.senderKeys,
      Buffer.from(bytes)
    );
    return b64(message.serialize());
  };

  const decryptFromGroup = (peer, body) =>
    groupDecrypt(address(peer), stores.senderKeys, unb64(body));

  return {
    address: { userId, deviceId },
    senderKeyDistribution,
    processSenderKeyDistribution,
    hasSenderKey,
    groupEncrypt: encryptForGroup,
    groupDecrypt: decryptFromGroup,
    bundle,
    publishedBundle,
    startSession,
    hasSession,
    encrypt,
    decrypt,
  };
};

export { createSignalDevice };
