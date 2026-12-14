// 1:1 snapshot sharing over Signal sessions (docs/architecture.md, "1:1
// sharing"). The snapshot's session key goes to each device of the recipient
// as a Signal message, one access-list entry per device. The server stores
// only ciphertext; unsharing removes the entries.
const ENVELOPE_VERSION = 1;

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const unb64 = (text) => Buffer.from(text, "base64");

const DEVICE_SEPARATOR = "-device-";

/** The access-list recipient id of one of `userId`'s devices. */
const deviceRecipientId = (userId, deviceId) => `${userId}${DEVICE_SEPARATOR}${deviceId}`;

/** Whether `recipientId` is one of `userId`'s devices. */
const isDeviceOf = (recipientId, userId) =>
  typeof recipientId === "string" &&
  recipientId.startsWith(`${userId}${DEVICE_SEPARATOR}`) &&
  /^\d+$/.test(recipientId.slice(userId.length + DEVICE_SEPARATOR.length));

/**
 * Encrypt `key` for every device of `userId` with a bundle, over `device`'s
 * Signal sessions, and store each as an access-list entry of `snapshotId`.
 * `skip(recipientId)` leaves a device out. Resolves to the recipient ids sent to.
 */
const sendKey = async ({ client, device, snapshotId, userId, key, skip = () => false }) => {
  const from = { userId: device.address.userId, deviceId: String(device.address.deviceId) };
  const sent = [];
  for (const bundle of await client.fetchPrekeyBundles(userId)) {
    const peer = { userId, deviceId: bundle.deviceId };
    const recipientId = deviceRecipientId(userId, bundle.deviceId);
    if (skip(recipientId)) {
      continue;
    }
    if (!(await device.hasSession(peer))) {
      await device.startSession({ ...bundle, userId });
    }
    const message = await device.encrypt(peer, key);
    await client.putAccessEntry({
      snapshotId,
      recipientId,
      ciphertext: b64(JSON.stringify({ v: ENVELOPE_VERSION, from, ...message })),
    });
    sent.push(recipientId);
  }
  return sent;
};

/**
 * The key in this device's access-list entry of `snapshotId`, and who sent
 * it: `{ key, from: { userId, deviceId } }`. Throws when there is none.
 */
const receiveKey = async ({ client, device, snapshotId }) => {
  const self = deviceRecipientId(device.address.userId, device.address.deviceId);
  const entries = await client.listAccessEntries(snapshotId);
  const mine = entries.find((entry) => entry.recipientId === self);
  if (mine === undefined) {
    throw new Error(`Session ${snapshotId}: no key was shared with this device`);
  }
  const envelope = JSON.parse(unb64(mine.ciphertext).toString("utf8"));
  if (envelope.v !== ENVELOPE_VERSION || typeof envelope.from?.userId !== "string") {
    throw new Error(`Session ${snapshotId}: unsupported key envelope`);
  }
  const key = Buffer.from(await device.decrypt(envelope.from, envelope));
  return { key, from: envelope.from };
};

/**
 * Share snapshots with other users. `client` is a `createSyncClient`, `device`
 * this device's `createSignalDevice`, and `sessionKey(snapshotId)` resolves to
 * the snapshot's session key (on the sharing side).
 *
 * - `share(snapshotId, recipient)`: send the key to every device of the
 *   `recipient` user that has published a bundle. Resolves to the recipient
 *   ids sent to; throws when the recipient has no devices.
 * - `unshare(snapshotId, recipient)`: remove the recipient's entries.
 *   Resolves to how many were removed. Keys already received stay readable
 *   to the recipient; rotating the key is up to the caller.
 * - `openShared(snapshotId)`: on the recipient's device, the shared key and
 *   its sender, `{ key, from }`. A Signal message decrypts once, so keep it.
 */
const createSnapshotSharing = ({ client, device, sessionKey }) => {
  const share = async (snapshotId, recipient) => {
    const key = await sessionKey(snapshotId);
    const sent = await sendKey({ client, device, snapshotId, userId: recipient, key });
    if (sent.length === 0) {
      throw new Error(`Cannot share ${snapshotId}: ${recipient} has published no devices`);
    }
    return sent;
  };

  const unshare = async (snapshotId, recipient) => {
    const entries = await client.listAccessEntries(snapshotId);
    let removed = 0;
    for (const { recipientId } of entries) {
      if (isDeviceOf(recipientId, recipient)) {
        removed += (await client.deleteAccessEntry({ snapshotId, recipientId })) ? 1 : 0;
      }
    }
    return removed;
  };

  const openShared = (snapshotId) => receiveKey({ client, device, snapshotId });

  return { share, unshare, openShared };
};

export { createSnapshotSharing, deviceRecipientId, isDeviceOf, receiveKey, sendKey };
