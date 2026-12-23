import { spawn, spawnSync } from "node:child_process";
import { showChanges as defaultShowChanges } from "./changes.js";

const PACKAGE = "@chealt/harness-cli";

/** The global install of the latest harness CLI, with bun under Bun and npm otherwise. */
const installCommand = ({ runtime = process.versions.bun === undefined ? "npm" : "bun" } = {}) =>
  runtime === "bun"
    ? { command: "bun", args: ["add", "--global", `${PACKAGE}@latest`] }
    : { command: "npm", args: ["install", "--global", `${PACKAGE}@latest`] };

/** The footer status key for the upgrade indicator, shown in place of the update notice. */
const UPGRADE_STATUS = "harness-upgrade";

const RESTART_FLAGS = new Set(["--session", "--cwd"]);

/**
 * The arguments that reopen the same session in the same directory and
 * continue it: the original ones without `--session`, `--cwd`, `--resume`
 * or a prompt, plus `--session <id> --cwd <cwd> --resume`.
 */
const restartArguments = ({ argv, sessionId, cwd, valueFlags = new Set() }) => {
  const kept = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (RESTART_FLAGS.has(argument)) {
      index += 1;
    } else if (argument === "--resume") {
      continue;
    } else if (valueFlags.has(argument)) {
      kept.push(argument, argv[index + 1]);
      index += 1;
    } else if (argument.startsWith("-")) {
      kept.push(argument);
    }
  }
  return [...kept, "--session", sessionId, "--cwd", cwd, "--resume"];
};

/** Run a command in the background; resolves on exit 0, rejects with its output otherwise. */
const runInBackground = ({ command, args }, { spawnProcess = spawn } = {}) =>
  new Promise((resolve, reject) => {
    const child = spawnProcess(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout?.on("data", (chunk) => (output += chunk));
    child.stderr?.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve(output)
        : reject(new Error(`${command} ${args.join(" ")} exited with ${code}: ${output.trim()}`))
    );
  });

const defaultRestart = (args) => {
  const result = spawnSync("chealt-harness", args, { stdio: "inherit" });
  process.exit(result.status ?? 1);
};

/**
 * The upgrade action shared by `/upgrade` and the footer's update notice:
 * installs the latest harness CLI in the background, and on success shuts pi
 * down and starts `chealt-harness` again on the same session and directory,
 * resuming it. On failure the session stays open and the error is shown.
 * While it runs, the footer shows an "Upgrading…" indicator (the
 * `harness-upgrade` status). Returns `async (ctx) => void`.
 */
const createUpgradeAction =
  ({
    argv = process.argv.slice(2),
    valueFlags,
    install = (command) => runInBackground(command),
    restart = defaultRestart,
    onExit = (handler) => process.once("exit", handler),
  } = {}) =>
  async (ctx) => {
    ctx.ui.notify(`Upgrading ${PACKAGE} in the background…`, "info");
    ctx.ui.setStatus(UPGRADE_STATUS, `Upgrading ${PACKAGE}…`);
    try {
      await install(installCommand());
    } catch (error) {
      ctx.ui.setStatus(UPGRADE_STATUS, undefined);
      ctx.ui.notify(`Upgrade failed: ${error instanceof Error ? error.message : error}`, "error");
      return;
    }
    const args = restartArguments({
      argv,
      sessionId: ctx.sessionManager.getSessionId(),
      cwd: ctx.cwd,
      valueFlags,
    });
    ctx.ui.setStatus(UPGRADE_STATUS, "Upgraded; restarting…");
    ctx.ui.notify("Upgraded; restarting on this session", "info");
    onExit(() => restart(args));
    ctx.shutdown();
  };

/** The `/upgrade` command, running the shared upgrade action or listing changes. */
const createUpgradeExtension =
  ({ showChanges = defaultShowChanges, ...options } = {}) =>
  (pi) => {
    const upgrade = createUpgradeAction(options);
    pi.registerCommand("upgrade", {
      description: `Install the latest ${PACKAGE} and restart on this session, or /upgrade show-changes to see what is new`,
      handler: (args, ctx) => {
        const [subcommand] = String(args ?? "")
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        return subcommand === "show-changes" ? showChanges(ctx) : upgrade(ctx);
      },
    });
  };

export {
  UPGRADE_STATUS,
  createUpgradeAction,
  createUpgradeExtension,
  installCommand,
  restartArguments,
  runInBackground,
};
