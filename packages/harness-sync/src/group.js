// Group snapshot sharing over Signal sender keys (docs/architecture.md,
// "Group sharing"). The owner device has one sender key per group. Its
// distribution message goes to every member device over 1:1 Signal sessions,
// stored as access-list entries under the group id. A snapshot's session key
// is then encrypted once with the sender key and stored as the snapshot's
// group access-list entry. The server sees only ciphertext; group membership
// is kept by the owner's client.
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { isDeviceOf, receiveKey, sendKey } from "./share.js";

const ENVELOPE_VERSION = 1;

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const unb64 = (text) => Buffer.from(text, "base64");

/** Groups this device owns: `{ [groupId]: { distributionId, members, snapshots } }`. */
const createGroupState = (path) => {
  let groups = {};
  if (path !== undefined) {
    try {
      groups = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      // No groups yet.
    }
  }
  const save = () => {
    if (path !== undefined) {
      writeFileSync(path, `${JSON.stringify(groups, null, 2)}\n`, { mode: 0o600 });
    }
  };
  return { groups, save };
};

/**
 * Share snapshots with groups. `client` is a `createSyncClient`, `device` this
 * device's `createSignalDevice`, `sessionKey(snapshotId)` resolves to a
 * snapshot's session key (on the owner's side) and `statePath` keeps the
 * groups this device owns across restarts.
 *
 * - `createGroup(groupId, members)`: create the group's sender key and send
 *   its distribution message to every device of each member user. Throws when
 *   the group exists or a member has no published devices.
 * - `addMember(groupId, userId)`: send the distribution message to the new
 *   member's devices, and re-encrypt the keys of the snapshots already shared
 *   with the group so the new member can read them too.
 * - `removeMember(groupId, userId)`: remove the member's distribution
 *   entries, create a new sender key (new `distributionId`), send it to the
 *   remaining members' devices and re-encrypt the group's snapshot keys with
 *   it. Keys the removed member already received stay readable to them: rotate
 *   those snapshots' session keys and call `rekeySnapshot`.
 * - `rekeySnapshot(snapshotId)`: re-encrypt the snapshot's current session
 *   key (after the caller rotated it) for every owned group sharing it.
 *   Resolves to the group ids updated.
 * - `shareWithGroup(snapshotId, groupId)`: encrypt the snapshot's key once
 *   with the sender key and store it as the snapshot's group entry.
 * - `openGroupShared(snapshotId, groupId)`: on a member's device, the shared
 *   key and its sender, `{ key, from }`. Accepts the group's distribution
 *   message first if needed. A sender-key message decrypts once, so keep the key.
 * - `members(groupId)`: the member user ids of a group this device owns.
 */
const createGroupSharing = ({ client, device, sessionKey, statePath }) => {
  const { groups, save } = createGroupState(statePath);
  const from = { userId: device.address.userId, deviceId: String(device.address.deviceId) };

  const owned = (groupId) => {
    const group = groups[groupId];
    if (group === undefined) {
      throw new Error(`Unknown group ${groupId}`);
    }
    return group;
  };

  const distribute = async (groupId, group, userId) => {
    const distribution = unb64(await device.senderKeyDistribution(group.distributionId));
    const sent = await sendKey({ client, device, snapshotId: groupId, userId, key: distribution });
    if (sent.length === 0) {
      throw new Error(`Cannot add ${userId} to ${groupId}: no published devices`);
    }
    return sent;
  };

  const putGroupEntry = async (snapshotId, groupId, group) => {
    const body = await device.groupEncrypt(group.distributionId, await sessionKey(snapshotId));
    const envelope = { v: ENVELOPE_VERSION, from, distributionId: group.distributionId, body };
    await client.putAccessEntry({
      snapshotId,
      groupId,
      ciphertext: b64(JSON.stringify(envelope)),
    });
  };

  const createGroup = async (groupId, members) => {
    if (groups[groupId] !== undefined) {
      throw new Error(`Group ${groupId} already exists`);
    }
    const group = { distributionId: randomUUID(), members: [], snapshots: [] };
    groups[groupId] = group;
    save();
    for (const userId of members) {
      await distribute(groupId, group, userId);
      group.members.push(userId);
      save();
    }
    return { groupId, members: [...group.members] };
  };

  const addMember = async (groupId, userId) => {
    const group = owned(groupId);
    if (group.members.includes(userId)) {
      return { groupId, members: [...group.members] };
    }
    const sent = await distribute(groupId, group, userId);
    group.members.push(userId);
    save();
    // The distribution message carries the sender key's current state only:
    // re-encrypt earlier snapshot keys so the new member can read them.
    for (const snapshotId of group.snapshots) {
      await putGroupEntry(snapshotId, groupId, group);
    }
    return { groupId, members: [...group.members], sent };
  };

  const removeMember = async (groupId, userId) => {
    const group = owned(groupId);
    if (!group.members.includes(userId)) {
      return { groupId, members: [...group.members] };
    }
    for (const { recipientId } of await client.listAccessEntries(groupId)) {
      if (isDeviceOf(recipientId, userId)) {
        await client.deleteAccessEntry({ snapshotId: groupId, recipientId });
      }
    }
    group.members = group.members.filter((member) => member !== userId);
    group.distributionId = randomUUID();
    save();
    for (const member of group.members) {
      await distribute(groupId, group, member);
    }
    for (const snapshotId of group.snapshots) {
      await putGroupEntry(snapshotId, groupId, group);
    }
    return { groupId, members: [...group.members] };
  };

  const rekeySnapshot = async (snapshotId) => {
    const updated = [];
    for (const [groupId, group] of Object.entries(groups)) {
      if (group.snapshots.includes(snapshotId)) {
        await putGroupEntry(snapshotId, groupId, group);
        updated.push(groupId);
      }
    }
    return updated;
  };

  const shareWithGroup = async (snapshotId, groupId) => {
    const group = owned(groupId);
    await putGroupEntry(snapshotId, groupId, group);
    if (!group.snapshots.includes(snapshotId)) {
      group.snapshots.push(snapshotId);
      save();
    }
  };

  const openGroupShared = async (snapshotId, groupId) => {
    const entries = await client.listAccessEntries(snapshotId);
    const entry = entries.find((candidate) => candidate.groupId === groupId);
    if (entry === undefined) {
      throw new Error(`Session ${snapshotId}: not shared with group ${groupId}`);
    }
    const envelope = JSON.parse(unb64(entry.ciphertext).toString("utf8"));
    if (envelope.v !== ENVELOPE_VERSION || typeof envelope.from?.userId !== "string") {
      throw new Error(`Session ${snapshotId}: unsupported group key envelope`);
    }
    if (!(await device.hasSenderKey(envelope.from, envelope.distributionId))) {
      const received = await receiveKey({ client, device, snapshotId: groupId });
      await device.processSenderKeyDistribution(received.from, b64(received.key));
    }
    const key = Buffer.from(await device.groupDecrypt(envelope.from, envelope.body));
    return { key, from: envelope.from };
  };

  const members = (groupId) => [...owned(groupId).members];

  return {
    createGroup,
    addMember,
    removeMember,
    rekeySnapshot,
    shareWithGroup,
    openGroupShared,
    members,
  };
};

export { createGroupSharing };
