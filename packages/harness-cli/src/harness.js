import { join } from "node:path";
import { openDurableHarness as openCoreHarness } from "@chealt/harness-core";
import { JsonlSessionStore, SqliteSessionStore } from "@chealt/harness-store";
import { resolveSyncClient, syncDisabled, syncServerUrl } from "@chealt/harness-sync";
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
 * closing, while sync is on. Sync failures are logged, never thrown: local
 * durability never depends on the network.
 *
 * `client` is a fixed sync client, or `undefined` to resolve the configured
 * one before every push, so signing in (or out) takes effect without a
 * restart. Adds `sync()` (push now), `setSync(enabled)` and `syncState()`
 * (`{ enabled, url, signedIn }`).
 */
const withSync = (harness, { client, enabled, agentDir, logger }) => {
  let on = enabled;
  const currentClient = () => client ?? resolveSyncClient({ agentDir });
  const push = async () => {
    if (!on) {
      return;
    }
    try {
      const active = currentClient();
      if (active === undefined) {
        return;
      }
      const [result] = await active.pushStore(harness.store, [harness.sessionId]);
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
    setSync: async (enabled) => {
      on = enabled;
      // Turning sync on catches the server up on what it missed.
      await push();
    },
    syncState: () => ({
      enabled: on,
      url: client === undefined ? syncServerUrl({ agentDir }) : undefined,
      signedIn: currentClient() !== undefined,
    }),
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
 * Sync is on by default: the session is pushed to the sync server
 * (`CHEALT_SYNC_URL`, the one `login` stored, or the deployed harness-cloud)
 * whenever this machine is signed in (`chealt-harness login`,
 * `CHEALT_SYNC_TOKEN`, or the workflow's OIDC token on GitHub Actions).
 * Pass `sync: false` (or set `CHEALT_SYNC=off`) to start with it off, or a
 * sync client to use that one. `setSync` switches it while running.
 */
const openDurableHarness = async (options = {}) => {
  const cwd = options.cwd ?? process.cwd();
  const agentDir = options.agentDir ?? getAgentDir();
  const configDefaults =
    options.configDefaults ?? loadHarnessConfig({ cwd, agentDir, path: options.configPath });
  const store = createStore(options, agentDir);
  try {
    const harness = await openCoreHarness({ ...options, cwd, agentDir, store, configDefaults });
    const fixed = options.sync !== false && options.sync !== true ? options.sync : undefined;
    return withSync(harness, {
      client: fixed,
      enabled: options.sync !== false && (fixed !== undefined || !syncDisabled()),
      agentDir,
      logger: options.logger,
    });
  } catch (error) {
    if (options.store === undefined) {
      store.close?.();
    }
    throw error;
  }
};

export { DEFAULT_DATABASE_PATH, DEFAULT_STORE_DIRECTORY, openDurableHarness };
