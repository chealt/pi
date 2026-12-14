import { join } from "node:path";
import { resolveSyncClient, resolveSyncConfig, syncEncrypted } from "./config.js";
import { loadOrCreateDeviceKeys } from "./device-keys.js";
import { SIGNAL_STATE_PATH } from "./prekeys.js";
import { createSignalDevice } from "./signal-session.js";
import { createEncryptedSyncClient } from "./snapshot-encryption.js";

/** Session keys for end-to-end encryption, under the agent dir. */
const SESSION_KEYS_PATH = "harness/session-keys.json";

/**
 * `resolveSyncClient` and this device's `createSignalDevice`, with keys under
 * `<agentDir>/harness/` and the `userId` and `deviceId` `login` stored:
 * `{ client, device, userId, deviceId }`, or `undefined` without sync. Throws
 * when the device address is missing.
 */
const resolveSignalDevice = (options = {}) => {
  const client = resolveSyncClient(options);
  if (client === undefined) {
    return undefined;
  }
  const { userId, deviceId } = resolveSyncConfig(options);
  const { agentDir } = options;
  if (agentDir === undefined || userId === undefined || deviceId === undefined) {
    throw new Error(
      "End-to-end encrypted sync needs the userId and deviceId stored by login: run login again"
    );
  }
  const device = createSignalDevice({
    keys: loadOrCreateDeviceKeys(agentDir),
    userId,
    deviceId,
    statePath: join(agentDir, SIGNAL_STATE_PATH),
  });
  return { client, device, userId, deviceId };
};

/** `createEncryptedSyncClient` over a `resolveSignalDevice` result. */
const encryptedClientFor = ({ client, device, userId }, agentDir) =>
  createEncryptedSyncClient({
    client,
    device,
    userId,
    keysPath: join(agentDir, SESSION_KEYS_PATH),
  });

/**
 * `resolveSyncClient`, encrypting end to end (`createEncryptedSyncClient`)
 * with `encrypt: true` or `$CHEALT_HARNESS_SYNC_E2E=1` (off by default until
 * the web UI can decrypt). It uses this device's keys under
 * `<agentDir>/harness/` and the `userId` and `deviceId` `login` stored, and
 * throws when they are missing. Node and Bun only (libsignal).
 */
const resolveEncryptedSyncClient = ({ encrypt, ...options } = {}) => {
  if (!syncEncrypted({ encrypt, env: options.env })) {
    return resolveSyncClient(options);
  }
  const resolved = resolveSignalDevice(options);
  return resolved === undefined ? undefined : encryptedClientFor(resolved, options.agentDir);
};

export { encryptedClientFor, resolveEncryptedSyncClient, resolveSignalDevice, SESSION_KEYS_PATH };
