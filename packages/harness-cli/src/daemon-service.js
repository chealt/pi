/**
 * `chealt-harness daemon install|uninstall`: runs the daemon in the
 * background and at login, as a launchd agent on macOS and a systemd user
 * unit on Linux.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";

const LAUNCHD_LABEL = "com.chealt.harness-daemon";
const SYSTEMD_UNIT = "chealt-harness-daemon.service";

const xml = (value) =>
  String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The launchd agent running `command` (an argument list) with `path` as its `PATH`. */
const launchdPlist = ({ command, path, log }) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${command.map((argument) => `    <string>${xml(argument)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xml(path)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;

/** A quoted systemd value: `%` starts a specifier, and `$` a variable in `ExecStart`. */
const quoted = (value) =>
  `"${String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;

/** The systemd user unit running `command` with `path` as its `PATH`. */
const systemdUnit = ({ command, path }) => `[Unit]
Description=chealt-harness daemon: continues sessions on this device

[Service]
ExecStart=${command.map((argument) => quoted(argument).replaceAll("$", "$$$$")).join(" ")}
Environment=${quoted(`PATH=${path}`)}
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`;

const run = (command, args) => {
  const { status, error, stderr } = spawnSync(command, args, { encoding: "utf8" });
  return { ok: status === 0, detail: error?.message ?? String(stderr ?? "").trim() };
};

/**
 * This platform's service: its `file`, its `content(command, path)`, and
 * the commands that `start` it (replacing a running one) and `stop` it.
 * A `stop` may fail when it isn't running.
 */
const serviceFor = ({ platform, home, uid }) => {
  if (platform === "darwin") {
    const file = join(home, "Library/LaunchAgents", `${LAUNCHD_LABEL}.plist`);
    const log = join(home, "Library/Logs/chealt-harness-daemon.log");
    return {
      file,
      logs: `Its log: ${log}`,
      content: (command, path) => launchdPlist({ command, path, log }),
      stop: [["launchctl", ["bootout", `gui/${uid}/${LAUNCHD_LABEL}`]]],
      start: [["launchctl", ["bootstrap", `gui/${uid}`, file]]],
      removed: [],
    };
  }
  if (platform === "linux") {
    return {
      file: join(home, ".config/systemd/user", SYSTEMD_UNIT),
      logs: `Its log: journalctl --user -u ${SYSTEMD_UNIT}`,
      content: (command, path) => systemdUnit({ command, path }),
      stop: [["systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT]]],
      start: [
        ["systemctl", ["--user", "daemon-reload"]],
        ["systemctl", ["--user", "enable", "--now", SYSTEMD_UNIT]],
      ],
      removed: [["systemctl", ["--user", "daemon-reload"]]],
    };
  }
  throw new Error(`daemon install supports macOS and Linux, not ${platform}`);
};

/** How often to try a start command again, half a second apart. */
const START_RETRIES = 10;

const defaults = () => ({
  platform: process.platform,
  home: homedir(),
  uid: userInfo().uid,
  exec: run,
  wait: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
});

/** Write the service for `command` and start it. Resolves to the text to show. */
const installDaemon = ({ command, path = process.env.PATH ?? "", ...options }) => {
  const { exec, wait, ...host } = { ...defaults(), ...options };
  const service = serviceFor(host);
  mkdirSync(dirname(service.file), { recursive: true });
  writeFileSync(service.file, service.content(command, path));
  for (const [name, args] of service.stop) {
    exec(name, args);
  }
  for (const [name, args] of service.start) {
    let result = exec(name, args);
    // launchd refuses to load an agent it is still unloading.
    for (let retry = 0; !result.ok && retry < START_RETRIES; retry += 1) {
      wait(500);
      result = exec(name, args);
    }
    if (!result.ok) {
      throw new Error(
        `Wrote ${service.file}, but ${name} ${args.join(" ")} failed: ${result.detail}`
      );
    }
  }
  return `The daemon runs now and at every login (${service.file}).\n${service.logs}`;
};

/** Stop the service and remove it. Resolves to the text to show. */
const uninstallDaemon = (options = {}) => {
  const { exec, ...host } = { ...defaults(), ...options };
  const service = serviceFor(host);
  if (!existsSync(service.file)) {
    return "The daemon isn't installed.";
  }
  for (const [name, args] of service.stop) {
    exec(name, args);
  }
  rmSync(service.file);
  for (const [name, args] of service.removed) {
    exec(name, args);
  }
  return `Stopped the daemon and removed ${service.file}.`;
};

export { installDaemon, uninstallDaemon };
