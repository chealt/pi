import { hostname } from "node:os";
import { createSyncClient } from "./client.js";
import { saveSyncCredentials, syncServerUrl } from "./config.js";
import { loadOrCreateDeviceKeys } from "./device-keys.js";
import { deviceLogin } from "./login.js";
import { publishDevicePrekeys } from "./prekeys.js";

/**
 * Sign this machine in to the sync server (`syncServerUrl`) with the
 * device-code flow: `onCode` shows the URL and code to approve in a
 * browser, signed in with a passkey. Stores the token, the account id and
 * this machine's device id, and this device's keys, then publishes the
 * device's prekey bundle (`publishDevicePrekeys`). Resolves to
 * `{ url, path, userId, deviceId, prekeys }`, where `prekeys` is the
 * publish result or `{ error }`: a failed publish doesn't fail the login,
 * and the next client start retries it.
 *
 * Node and Bun only: the device keys need `@signalapp/libsignal-client`, so
 * this is `@chealt/harness-sync/login`, not part of the main entry that
 * Workers import.
 */
const loginToSync = async ({
  agentDir,
  url,
  env,
  label = `chealt-harness on ${hostname()}`,
  onCode,
  fetch,
}) => {
  const serverUrl = syncServerUrl({ agentDir, env, url });
  const { token, userId, deviceId } = await deviceLogin({ url: serverUrl, label, onCode, fetch });
  const path = saveSyncCredentials(agentDir, { url: serverUrl, token, userId, deviceId });
  loadOrCreateDeviceKeys(agentDir);
  let prekeys;
  if (typeof userId === "string" && Number.isInteger(deviceId)) {
    const client = createSyncClient({ url: serverUrl, token, userId, fetch });
    try {
      prekeys = await publishDevicePrekeys({ agentDir, client, userId, deviceId });
    } catch (error) {
      prekeys = { error };
    }
  }
  return { url: serverUrl, path, userId, deviceId, prekeys };
};

export { loginToSync };
export { publishDevicePrekeys } from "./prekeys.js";
