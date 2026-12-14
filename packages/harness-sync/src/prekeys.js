import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEVICE_KEYS_PATH,
  generatePreKeys,
  loadOrCreateDeviceKeys,
  saveDeviceKeys,
} from "./device-keys.js";
import { createSignalDevice } from "./signal-session.js";

/** Where the device's Signal state (sessions, used prekeys) lives, under the agent dir. */
const SIGNAL_STATE_PATH = "harness/signal-state.json";

/** Refill one-time prekeys when fewer than this many are left on the server. */
const MIN_ONE_TIME_PREKEYS = 20;
/** How many one-time prekeys a refill leaves on the server. */
const TARGET_ONE_TIME_PREKEYS = 100;

const usedPreKeys = (statePath) => {
  try {
    const { usedPreKeys: used } = JSON.parse(readFileSync(statePath, "utf8"));
    return new Set(Array.isArray(used) ? used : []);
  } catch {
    return new Set();
  }
};

/**
 * Publish this device's prekey bundle and keep its one-time prekeys topped
 * up. Asks the server which one-time prekeys it still holds; when the device
 * has no bundle there yet, or fewer than `minimum` are left, it generates new
 * ones (saved in `<agentDir>/harness/device-keys.json`) up to `target` and
 * publishes the bundle with the ones left plus the new ones. Prekeys the
 * server already handed out are never published again. Resolves to
 * `{ published, oneTimePrekeys, added }`: whether it uploaded, how many
 * one-time prekeys the server holds, and how many were generated.
 *
 * Call it after `loginToSync` and when a sync client starts. Run it before
 * creating a `createSignalDevice` for the same keys, since new prekeys are
 * only seen by devices created afterwards.
 */
const publishDevicePrekeys = async ({
  agentDir,
  client,
  userId,
  deviceId,
  statePath = join(agentDir, SIGNAL_STATE_PATH),
  minimum = MIN_ONE_TIME_PREKEYS,
  target = TARGET_ONE_TIME_PREKEYS,
}) => {
  if (typeof userId !== "string" || !Number.isInteger(deviceId)) {
    throw new TypeError("publishDevicePrekeys needs the userId and deviceId stored at login");
  }
  let keys = loadOrCreateDeviceKeys(agentDir);
  const used = usedPreKeys(statePath);
  const unused = keys.preKeys.filter(({ id }) => !used.has(id));
  const status = await client.prekeyStatus({ userId, deviceId });
  const onServer = status === undefined ? undefined : new Set(status.oneTimePrekeyIds);
  const available =
    onServer === undefined ? unused : unused.filter(({ id }) => onServer.has(String(id)));
  const current =
    onServer !== undefined && available.length >= minimum && available.length === onServer.size;
  if (current) {
    return { published: false, oneTimePrekeys: available.length, added: 0 };
  }

  const missing = available.length < minimum ? Math.max(0, target - available.length) : 0;
  const fresh =
    missing === 0
      ? []
      : generatePreKeys(missing, Math.max(0, ...keys.preKeys.map(({ id }) => id)) + 1);
  if (fresh.length > 0 || unused.length < keys.preKeys.length) {
    // Used prekeys can't be used again, so they are dropped.
    keys = { ...keys, preKeys: [...unused, ...fresh] };
    saveDeviceKeys(join(agentDir, DEVICE_KEYS_PATH), keys);
  }

  const publish = new Set([...available, ...fresh].map(({ id }) => String(id)));
  const device = createSignalDevice({ keys, userId, deviceId, statePath });
  const bundle = device.publishedBundle();
  const result = await client.uploadPrekeys({
    userId,
    ...bundle,
    oneTimePrekeys: bundle.oneTimePrekeys.filter(({ id }) => publish.has(id)),
  });
  return { published: true, oneTimePrekeys: result.oneTimePrekeys, added: fresh.length };
};

export { MIN_ONE_TIME_PREKEYS, SIGNAL_STATE_PATH, TARGET_ONE_TIME_PREKEYS, publishDevicePrekeys };
