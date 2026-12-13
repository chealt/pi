import { randomBytes } from "node:crypto";
import { serveHarness } from "@chealt/harness-server/bun";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { loadHarnessConfig } from "./config.js";

/**
 * Start the harness server API on 127.0.0.1 over the session store the CLI
 * uses (`<agentDir>/harness/harness.sqlite` unless `databasePath`,
 * `storeDirectory` or `store` is given), so a local UI sees the CLI's
 * sessions. The port is random unless `port` is given; the token is
 * generated unless `token` is given. Returns `{ url, token, close }`.
 */
const startLocalServer = (options = {}) => {
  const cwd = options.cwd ?? process.cwd();
  const agentDir = options.agentDir ?? getAgentDir();
  const token = options.token ?? randomBytes(32).toString("hex");
  const { url, stop } = serveHarness({
    ...options,
    cwd,
    agentDir,
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    token,
    configDefaults:
      options.configDefaults ?? loadHarnessConfig({ cwd, agentDir, path: options.configPath }),
  });
  return { url: url.toString(), token, close: stop };
};

export { startLocalServer };
