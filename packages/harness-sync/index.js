export { SyncError, createSyncClient } from "./src/client.js";
export {
  SYNC_CREDENTIALS_PATH,
  readSyncCredentials,
  resolveSyncClient,
  resolveSyncConfig,
} from "./src/config.js";
export { deviceLogin } from "./src/login.js";
export { createMemorySyncServer } from "./src/memory-server.js";
export { detectOrigin, githubActionsToken } from "./src/origin.js";
export {
  PREKEY_PREFIX,
  PROTOCOL_VERSION,
  SYNC_PREFIX,
  sameEntry,
  sessionMetadata,
  sessionStatus,
  validateFetchedPrekeyBundle,
  validatePrekeyBundle,
} from "./src/protocol.js";
export { startContinuousSync } from "./src/syncer.js";
