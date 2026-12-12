import { join } from "node:path";
import { openDurableHarness as openCoreHarness } from "@chealt/harness-core";
import { JsonlSessionStore, SqliteSessionStore } from "@chealt/harness-store";
import { resolveSyncClient } from "@chealt/harness-sync";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { loadHarnessConfig } from "./config.js";

const DEFAULT_DATABASE_PATH = "harness/harness.sqlite";
const DEFAULT_STORE_DIRECTORY = "harness/sessions";

const createStore = (options, agentDir) => {
  if (options.store !== undefined) {
    return options.store;
  }
  if (options.storeDirectory !== undefined) {
    return new JsonlSessionStore(options.storeDirectory);
  }
  return new SqliteSessionStore(options.databasePath ?? join(agentDir, DEFAULT_DATABASE_PATH));
};

const describeError = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Push the session to the cloud after every prompt and resume, and before
 * closing. Sync failures are logged, never thrown: local durability never
 * depends on the network.
 */
const withSync = (harness, client, logger) => {
  const push = async () => {
    try {
      const [result] = await client.pushStore(harness.store, [harness.sessionId]);
      if (result?.error !== undefined) {
        throw result.error;
      }
      if (result !== undefined && result.pushed > 0) {
        logger?.log?.(`synced ${result.pushed} entries (${result.sequence} in total)`);
      }
    } catch (error) {
      (logger?.log ?? console.error)(`sync failed: ${describeError(error)}`);
    }
  };
  const after =
    (run) =>
    async (...args) => {
      try {
        return await run(...args);
      } finally {
        await push();
      }
    };
  return {
    ...harness,
    sync: push,
    prompt: after(harness.prompt),
    resume: after(harness.resume),
    close: async () => {
      await push();
      await harness.close();
    },
  };
};

/**
 * Open the durable harness with the Bun/Node defaults: `cwd` falls back to
 * `process.cwd()` and the store to a SQLite database in the agent directory
 * (or a JSONL directory with `storeDirectory`). Everything else is
 * `openDurableHarness` from `@chealt/harness-core`. The config file
 * (`configPath`, or `.pi/harness.json` and `<agentDir>/harness.json`) sets
 * `configDefaults` unless they are passed.
 *
 * The session is synced to the cloud when a sync server is configured
 * (`CHEALT_SYNC_URL`, `CHEALT_SYNC_TOKEN`, `chealt-harness-sync login`, or
 * the workflow's OIDC token on GitHub Actions): pass `sync: false` (or set
 * `CHEALT_SYNC=off`) to turn it off, or a sync client to use that one.
 */
const openDurableHarness = async (options = {}) => {
  const cwd = options.cwd ?? process.cwd();
  const agentDir = options.agentDir ?? getAgentDir();
  const configDefaults =
    options.configDefaults ?? loadHarnessConfig({ cwd, agentDir, path: options.configPath });
  const store = createStore(options, agentDir);
  try {
    const harness = await openCoreHarness({ ...options, cwd, agentDir, store, configDefaults });
    const client =
      options.sync === false ? undefined : (options.sync ?? resolveSyncClient({ agentDir }));
    return client === undefined ? harness : withSync(harness, client, options.logger);
  } catch (error) {
    if (options.store === undefined) {
      store.close?.();
    }
    throw error;
  }
};

export { DEFAULT_DATABASE_PATH, DEFAULT_STORE_DIRECTORY, openDurableHarness };
