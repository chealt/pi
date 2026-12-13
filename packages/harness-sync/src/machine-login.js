import { hostname } from "node:os";
import { saveSyncCredentials, syncServerUrl } from "./config.js";
import { loadOrCreateDeviceKeys } from "./device-keys.js";
import { deviceLogin } from "./login.js";

/**
 * Sign this machine in to the sync server (`syncServerUrl`) with the
 * device-code flow: `onCode` shows the URL and code to approve in a
 * browser, signed in with a passkey. Stores the token and this device's
 * keys, and resolves to `{ url, path }`.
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
  const { token } = await deviceLogin({ url: serverUrl, label, onCode, fetch });
  const path = saveSyncCredentials(agentDir, { url: serverUrl, token });
  loadOrCreateDeviceKeys(agentDir);
  return { url: serverUrl, path };
};

export { loginToSync };
