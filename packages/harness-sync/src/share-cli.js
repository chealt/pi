// The `share`, `unshare` and `group` commands of chealt-harness-sync
// (Node and Bun only: libsignal).
import { join } from "node:path";
import { encryptedClientFor, resolveSignalDevice } from "./e2e-config.js";
import { createGroupSharing } from "./group.js";

/** Groups this device owns (members, sender key, shared sessions), under the agent dir. */
const GROUPS_PATH = "harness/groups.json";

const SHARE_USAGE = `  share <session-id> <user-id>
                       Send the session's key to every device of a user
  share <session-id> --group <group-id>
                       Share the session with a group you own
  unshare <session-id> <user-id>
                       Remove a user's access to the session (keys they already
                       received stay readable to them)
  group create <group-id> [user-id...]
                       Create a group with a new sender key
  group add <group-id> <user-id>
                       Add a member; sessions shared with the group follow
  group remove <group-id> <user-id>
                       Remove a member and rotate the group's sender key
  group members <group-id>
                       List a group's members`;

/** Whether `positionals` (and `group`) form a valid share command. */
const validShareCommand = ([command, ...args], { group } = {}) => {
  if (command === "share") {
    return group === undefined ? args.length === 2 : args.length === 1;
  }
  if (command === "unshare") {
    return group === undefined && args.length === 2;
  }
  if (command === "group") {
    const [action, ...rest] = args;
    if (group !== undefined || rest.length === 0) {
      return false;
    }
    return (
      action === "create" ||
      (["add", "remove"].includes(action) && rest.length === 2) ||
      (action === "members" && rest.length === 1)
    );
  }
  return false;
};

/**
 * Run a share command. `positionals` are the CLI's (`["share", id, user]`,
 * `["group", "add", group, user]`, ...), `group` the `--group` option, and
 * `options` go to `resolveSignalDevice` (`agentDir`, `url`, `env`, `fetch`).
 * Sessions must have been pushed with end-to-end encryption from this account.
 * Resolves to the lines to print; throws on errors.
 */
const runShareCommand = async ([command, ...args], { group, ...options }) => {
  const resolved = resolveSignalDevice(options);
  if (resolved === undefined) {
    throw new Error("Not signed in: run `chealt-harness-sync login` first");
  }
  const client = encryptedClientFor(resolved, options.agentDir);
  const groups = createGroupSharing({
    client: resolved.client,
    device: resolved.device,
    sessionKey: client.sessionKey,
    statePath: join(options.agentDir, GROUPS_PATH),
  });

  if (command === "share" && group !== undefined) {
    const [sessionId] = args;
    await groups.shareWithGroup(sessionId, group);
    return [`${sessionId}: shared with group ${group}`];
  }
  if (command === "share") {
    const [sessionId, userId] = args;
    const sent = await client.share(sessionId, userId);
    return [`${sessionId}: shared with ${userId} (${sent.length} devices)`];
  }
  if (command === "unshare") {
    const [sessionId, userId] = args;
    const removed = await client.unshare(sessionId, userId);
    return [`${sessionId}: unshared from ${userId} (${removed} devices)`];
  }
  const [action, groupId, ...userIds] = args;
  if (action === "create") {
    const { members } = await groups.createGroup(groupId, userIds);
    return [`${groupId}: created with ${members.length} members`];
  }
  if (action === "add") {
    const { members } = await groups.addMember(groupId, userIds[0]);
    return [`${groupId}: ${members.length} members (${members.join(", ")})`];
  }
  if (action === "remove") {
    const { members } = await groups.removeMember(groupId, userIds[0]);
    return [
      `${groupId}: removed ${userIds[0]}; ${members.length} members left, sender key rotated`,
    ];
  }
  return groups.members(groupId);
};

export { GROUPS_PATH, SHARE_USAGE, runShareCommand, validShareCommand };
