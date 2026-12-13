import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { startLocalServer } from "./local-server.js";

const DEFAULT_UI_HOST = "127.0.0.1";
const DEFAULT_UI_PORT = 4321;
const START_ATTEMPTS = 3;

/** Listen on `port` (0: any) for a moment: the port, or `undefined` when it is taken. */
const probePort = (host, port) =>
  new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(undefined));
    server.listen(port, host, () => {
      const { port: bound } = server.address();
      server.close(() => resolve(bound));
    });
  });

/** `preferred` when it is free, otherwise any free port. */
const pickPort = async (host, preferred) =>
  (preferred === undefined ? undefined : await probePort(host, preferred)) ??
  (await probePort(host, 0));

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
      // Another process may have answered on a port taken after the check:
      // the UI server exits soon when it cannot bind.
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (child.exitCode !== null) {
        throw new Error(`The UI server exited with code ${child.exitCode}`);
      }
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
 * server pointed at it, on `uiPort`, or 4321 when it is free and any free
 * port otherwise. Needs no Cloud sign-in. Returns `{ url, exited, close }`.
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
  const spawnUi = (port) => {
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
    const stop = async () => {
      if (child.exitCode === null) {
        child.kill();
        await exited;
      }
    };
    return { child, exited, stop };
  };
  // A given port must be free; otherwise prefer the default port and fall
  // back to any free one, retrying when another process takes the port
  // between the check and the UI binding it.
  for (let attempt = 1; ; attempt += 1) {
    const port =
      options.uiPort ?? (await pickPort(host, attempt === 1 ? DEFAULT_UI_PORT : undefined));
    if (options.uiPort !== undefined && (await probePort(host, port)) === undefined) {
      await server.close();
      throw new Error(`Port ${port} on ${host} is already in use`);
    }
    const ui = spawnUi(port);
    const url = `http://${host}:${port}/`;
    try {
      await waitForUi(url, ui.child);
      const close = async () => {
        await ui.stop();
        await server.close();
      };
      return { url, exited: ui.exited, close };
    } catch (error) {
      await ui.stop();
      if (options.uiPort !== undefined || attempt >= START_ATTEMPTS) {
        await server.close();
        throw error;
      }
    }
  }
};

export { DEFAULT_UI_ENTRY, DEFAULT_UI_PORT, startLocalUi };
