import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { startLocalServer } from "./local-server.js";

const DEFAULT_UI_HOST = "127.0.0.1";

/** A free port on `host`, for the UI server when none is given. */
const freePort = (host) =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, host, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** The built `@chealt/harness-ui` Node server in this repository. */
const DEFAULT_UI_ENTRY = fileURLToPath(
  new URL("../../harness-ui/dist/server/entry.mjs", import.meta.url)
);

const waitForUi = async (url, child, timeout = 15_000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`The UI server exited with code ${child.exitCode}`);
    }
    try {
      await fetch(url, { redirect: "manual" });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`The UI server did not start at ${url}`);
};

/**
 * Run the web UI locally: the harness server API over the CLI's session
 * store (see `startLocalServer`) and the built `@chealt/harness-ui` Node
 * server pointed at it, on a free port unless `uiPort` is given. Needs no
 * Cloud sign-in. Returns `{ url, exited, close }`.
 */
const startLocalUi = async (options = {}) => {
  const entry = options.uiEntry ?? process.env.CHEALT_HARNESS_UI_ENTRY ?? DEFAULT_UI_ENTRY;
  if (!existsSync(entry)) {
    throw new Error(
      `The UI is not built: ${entry} is missing (run \`bun run build\` in packages/harness-ui)`
    );
  }
  const server = startLocalServer(options);
  const host = options.host ?? DEFAULT_UI_HOST;
  const port = options.uiPort ?? (await freePort(host));
  const child = spawn(options.runtime ?? process.execPath, [entry], {
    env: {
      ...process.env,
      HARNESS_URL: server.url,
      HARNESS_TOKEN: server.token,
      HOST: host,
      PORT: String(port),
    },
    stdio: options.stdio ?? "inherit",
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const close = async () => {
    if (child.exitCode === null) {
      child.kill();
      await exited;
    }
    await server.close();
  };
  const url = `http://${host}:${port}/`;
  try {
    await waitForUi(url, child);
  } catch (error) {
    await close();
    throw error;
  }
  return { url, exited, close };
};

export { DEFAULT_UI_ENTRY, startLocalUi };
