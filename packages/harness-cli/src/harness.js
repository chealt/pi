import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDurableRuntime, openDurableHarness as openCoreHarness } from "@chealt/harness-core";
import { ObservableSessionStore } from "@chealt/harness-server";
import { JsonlSessionStore, SqliteSessionStore } from "@chealt/harness-store";
import { syncDisabled } from "@chealt/harness-sync";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { backfillArtifacts } from "./backfill-artifacts.js";
import { loadHarnessConfig } from "./config.js";
import { createGitStateExtension } from "./git-state.js";
import { commitResolver } from "./resolve-commit.js";
import { takeSyncEnv } from "./sync-env.js";
import { createHarnessSync } from "./sync.js";
import { startLocalUi } from "./ui.js";

const DEFAULT_DATABASE_PATH = "harness/harness.sqlite";
const DEFAULT_STORE_DIRECTORY = "harness/sessions";

const SKILLS_DIRECTORY = fileURLToPath(new URL("../skills", import.meta.url));

/**
 * Skills every harness session gets: `rebase-branch`, so the agent rebases
 * instead of merging when it brings a branch up to date with its base.
 */
const DEFAULT_SKILL_PATHS = Object.freeze([join(SKILLS_DIRECTORY, "rebase-branch")]);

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
 * The Bun/Node defaults shared by `openDurableHarness` and
 * `openDurableRuntime`: the working directory, the agent directory, the
 * store, the config file and sync (a pi extension, see `sync.js`).
 */
const prepare = (options) => {
  const cwd = options.cwd ?? process.cwd();
  const agentDir = options.agentDir ?? getAgentDir();
  const configDefaults =
    options.configDefaults ?? loadHarnessConfig({ cwd, agentDir, path: options.configPath });
  // Observable, so the local web UI (which serves the same store) streams
  // the entries the TUI writes, such as the next session's link (sync.js).
  const store = new ObservableSessionStore(createStore(options, agentDir));
  // Before the session opens, so its manager loads what this records.
  const backfilled =
    options.backfillArtifacts === false
      ? []
      : backfillArtifacts({
          store,
          agentDir,
          logger: options.logger,
          ...(options.resolveCommit === undefined
            ? {}
            : { resolverFor: () => options.resolveCommit }),
        });
  const fixed = options.sync !== false && options.sync !== true ? options.sync : undefined;
  const sync = createHarnessSync({
    agentDir,
    store,
    client: fixed,
    enabled: options.sync !== false && (fixed !== undefined || !syncDisabled()),
    logger: options.logger,
    // The sync token, which the agent's tools don't get.
    env: takeSyncEnv(),
    // The TUI runs the web UI locally while it is not syncing to the cloud.
    startLocalUi:
      options.localUi === false
        ? undefined
        : (options.localUi ??
          (() => startLocalUi({ cwd, agentDir, store, configDefaults, stdio: "ignore" }))),
  });
  const {
    storeExtensionFactories = [],
    gitState: _gitState,
    readGitState: _readGitState,
    ...inheritedOptions
  } = options;
  const coreOptions = {
    ...inheritedOptions,
    cwd,
    agentDir,
    store,
    configDefaults,
    resolveCommit: inheritedOptions.resolveCommit ?? commitResolver(cwd),
    resourceLoaderOptions: {
      ...inheritedOptions.resourceLoaderOptions,
      additionalSkillPaths: [
        ...(inheritedOptions.resourceLoaderOptions?.additionalSkillPaths ?? []),
        ...DEFAULT_SKILL_PATHS,
      ],
    },
    extensionFactories: [
      ...(inheritedOptions.extensionFactories ?? []),
      // Extensions that read the store, such as the editor's prompt history.
      ...storeExtensionFactories.map((create) => create(store)),
      // Before sync, so the run's last push carries the turn's git state.
      ...(options.gitState === false
        ? []
        : [
            {
              name: "git-state",
              factory: createGitStateExtension(
                options.readGitState === undefined ? {} : { read: options.readGitState }
              ),
            },
          ]),
      sync.extension,
    ],
  };
  const closeStore = () => {
    if (options.store === undefined) {
      store.close?.();
    }
  };
  // The sessions the backfill read, to the server that has them, after
  // the harness opened (`skip`: the one it pushes itself). They are not
  // running here, so their metadata says idle, as when one is replaced.
  const pushBackfilled = (skip) => {
    if (backfilled.length > 0) {
      sync.pushExisting(backfilled, { skip, ended: true }).catch(() => {});
    }
  };
  return { coreOptions, sync, closeStore, pushBackfilled };
};

/** `sync()` (push now), `setSync(enabled)` and `syncState()` on a harness. */
const syncApi = (harness, sync) => {
  sync.attach(harness.sessionId);
  const after =
    (run) =>
    async (...args) => {
      try {
        return await run(...args);
      } finally {
        await sync.push();
      }
    };
  return {
    ...harness,
    sync: sync.push,
    setSync: sync.setEnabled,
    syncState: () => {
      const { enabled, url, signedIn, localUrl } = sync.state();
      return { enabled, url, signedIn, localUrl };
    },
    // A resume continues the agent without a run of its own, so push after it.
    resume: after(harness.resume),
    close: async () => {
      // Closing ends the session even when its log stops mid-turn.
      await sync.push({ ended: true });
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
 * Sync is on by default: the session is pushed to the sync server during
 * every turn (before each model request), after every run and before closing
 * (`CHEALT_SYNC_URL`, the one `login` stored, or the deployed harness-cloud)
 * whenever this machine is signed in (`chealt-harness login`,
 * or `CHEALT_SYNC_TOKEN`).
 * Opening takes the token out of `process.env`
 * (`sync-env.js`), so the agent's tools never see it.
 * Pass `sync: false` (or set `CHEALT_SYNC=off`) to start with it off, or a
 * sync client to use that one. `setSync` switches it while running.
 *
 * Once per backfill version, opening first records the commits, issues and
 * pull requests of the sessions from before they were recorded as a
 * session runs, and what their tool calls did to them, then re-pushes every
 * session it read that the sync server already has, so their metadata gets
 * what this version records (`backfill-artifacts.js`).
 * `backfillArtifacts: false` skips it.
 *
 * At the end of every turn, it records the working tree's git state
 * (remote, branch, HEAD and the number of uncommitted files) in the session
 * when it changed, so the synced metadata has it as `git` (`git-state.js`).
 * `gitState: false` skips it.
 */
const openDurableHarness = async (options = {}) => {
  const { coreOptions, sync, closeStore, pushBackfilled } = prepare(options);
  try {
    const harness = syncApi(await openCoreHarness(coreOptions), sync);
    pushBackfilled(harness.sessionId);
    return harness;
  } catch (error) {
    closeStore();
    throw error;
  }
};

/**
 * The durable harness as a pi `AgentSessionRuntime` for pi's
 * `InteractiveMode` (see `createDurableRuntime` in `@chealt/harness-core`),
 * with the same defaults and sync as `openDurableHarness`. Resolves to
 * `{ runtime, harness }`; `harness` has the same API as
 * `openDurableHarness`'s.
 */
const openDurableRuntime = async (options = {}) => {
  const { coreOptions, sync, closeStore, pushBackfilled } = prepare(options);
  try {
    const { runtime, harness } = await createDurableRuntime(coreOptions);
    const synced = syncApi(harness, sync);
    pushBackfilled(synced.sessionId);
    return { runtime, harness: synced };
  } catch (error) {
    closeStore();
    throw error;
  }
};

export {
  DEFAULT_DATABASE_PATH,
  DEFAULT_SKILL_PATHS,
  DEFAULT_STORE_DIRECTORY,
  openDurableHarness,
  openDurableRuntime,
};
