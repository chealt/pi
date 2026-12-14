import { join } from "node:path";
import { resolveSyncClient, resolveSyncConfig, syncEncrypted } from "./config.js";
import { loadOrCreateDeviceKeys } from "./device-keys.js";
import { createSignalDevice } from "./signal-session.js";
import { createEncryptedSyncClient } from "./snapshot-encryption.js";

/** Signal session state and session keys for end-to-end encryption, under the agent dir. */
const SIGNAL_STATE_PATH = "harness/signal-state.json";
const SESSION_KEYS_PATH = "harness/session-keys.json";

/**
 * `resolveSyncClient`, encrypting end to end (`createEncryptedSyncClient`)
 * with `encrypt: true` or `$CHEALT_HARNESS_SYNC_E2E=1` (off by default until
 * the web UI can decrypt). It uses this device's keys under
 * `<agentDir>/harness/` and the `userId` and `deviceId` `login` stored, and
 * throws when they are missing. Node and Bun only (libsignal).
 */
const resolveEncryptedSyncClient = ({ encrypt, ...options } = {}) => {
  const client = resolveSyncClient(options);
  if (client === undefined || !syncEncrypted({ encrypt, env: options.env })) {
    return client;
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
  return createEncryptedSyncClient({
    client,
    device,
    userId,
    keysPath: join(agentDir, SESSION_KEYS_PATH),
  });
};

export { resolveEncryptedSyncClient, SESSION_KEYS_PATH };
