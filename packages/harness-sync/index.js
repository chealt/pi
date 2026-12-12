export { SyncError, createSyncClient } from "./src/client.js";
export { deviceLogin } from "./src/login.js";
export { createMemorySyncServer } from "./src/memory-server.js";
export { detectOrigin, githubActionsToken } from "./src/origin.js";
export {
  PROTOCOL_VERSION,
  SYNC_PREFIX,
  sameEntry,
  sessionMetadata,
  sessionStatus,
} from "./src/protocol.js";
export { startContinuousSync } from "./src/syncer.js";
