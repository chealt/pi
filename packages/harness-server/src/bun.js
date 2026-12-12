import { join } from "node:path";
import { JsonlSessionStore, SqliteSessionStore } from "@chealt/harness-store";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { createHarnessHandler } from "./handler.js";

const DEFAULT_HOSTNAME = "127.0.0.1";
const DEFAULT_PORT = 4317;
const DEFAULT_DATABASE_PATH = "harness/harness.sqlite";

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
 * Serve the harness API with `Bun.serve`, on localhost by default. The store
 * defaults to the SQLite database `@chealt/harness-cli` uses, so the CLI and
 * the server share sessions. Returns the Bun server, the handler and
 * `stop()`, which closes the harnesses and the store.
 */
const serveHarness = (options = {}) => {
  const agentDir = options.agentDir ?? options.harnessOptions?.agentDir ?? getAgentDir();
  const store = createStore(options, agentDir);
  const handler = createHarnessHandler({
    ...options,
    cwd: options.cwd ?? process.cwd(),
    store,
    harnessOptions: { agentDir, ...options.harnessOptions },
  });
  const server = Bun.serve({
    hostname: options.hostname ?? DEFAULT_HOSTNAME,
    port: options.port ?? DEFAULT_PORT,
    // Event streams send a heartbeat every 15 seconds.
    idleTimeout: 60,
    fetch: handler.fetch,
  });
  const stop = async () => {
    await handler.close();
    await server.stop(true);
    if (options.store === undefined) {
      store.close?.();
    }
  };
  return { server, handler, url: server.url, stop };
};

export { DEFAULT_HOSTNAME, DEFAULT_PORT, serveHarness };
