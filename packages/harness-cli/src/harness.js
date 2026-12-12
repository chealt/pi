import { join } from "node:path";
import { openDurableHarness as openCoreHarness } from "@chealt/harness-core";
import { JsonlSessionStore, SqliteSessionStore } from "@chealt/harness-store";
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

/**
 * Open the durable harness with the Bun/Node defaults: `cwd` falls back to
 * `process.cwd()` and the store to a SQLite database in the agent directory
 * (or a JSONL directory with `storeDirectory`). Everything else is
 * `openDurableHarness` from `@chealt/harness-core`. The config file
 * (`configPath`, or `.pi/harness.json` and `<agentDir>/harness.json`) sets
 * `configDefaults` unless they are passed.
 */
const openDurableHarness = async (options = {}) => {
  const cwd = options.cwd ?? process.cwd();
  const agentDir = options.agentDir ?? getAgentDir();
  const configDefaults =
    options.configDefaults ?? loadHarnessConfig({ cwd, agentDir, path: options.configPath });
  const store = createStore(options, agentDir);
  try {
    return await openCoreHarness({ ...options, cwd, agentDir, store, configDefaults });
  } catch (error) {
    if (options.store === undefined) {
      store.close?.();
    }
    throw error;
  }
};

export { DEFAULT_DATABASE_PATH, DEFAULT_STORE_DIRECTORY, openDurableHarness };
