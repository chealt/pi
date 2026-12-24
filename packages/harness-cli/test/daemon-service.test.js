import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installDaemon, uninstallDaemon } from "../src/daemon-service.js";

let home;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "daemon-service-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Records the commands, failing the ones whose line includes `failing`. */
const recorder = (failing) => {
  const calls = [];
  const exec = (command, args) => {
    const line = [command, ...args].join(" ");
    calls.push(line);
    return { ok: failing === undefined || !line.includes(failing), detail: "no bus" };
  };
  return { calls, exec };
};

const command = ["/usr/bin/node", "/opt/a & b/cli.js", "daemon", "--root", "/work/100% $HOME"];

describe("daemon install", () => {
  test("macOS: a launchd agent, replacing a running one", () => {
    const { calls, exec } = recorder("bootout");
    const text = installDaemon({
      platform: "darwin",
      home,
      uid: 501,
      exec,
      command,
      path: "/bin",
    });
    const file = join(home, "Library/LaunchAgents/com.chealt.harness-daemon.plist");
    expect(readFileSync(file, "utf8")).toContain("<string>/opt/a &amp; b/cli.js</string>");
    expect(calls).toEqual([
      "launchctl bootout gui/501/com.chealt.harness-daemon",
      `launchctl bootstrap gui/501 ${file}`,
    ]);
    expect(text).toContain(file);
  });

  test("macOS: waits for a running agent to unload", () => {
    let refusals = 2;
    const exec = (_name, [action]) => {
      const ok = action !== "bootstrap" || refusals === 0;
      refusals -= ok ? 0 : 1;
      return { ok, detail: "Input/output error" };
    };
    const waits = [];
    const wait = (ms) => waits.push(ms);
    installDaemon({ platform: "darwin", home, uid: 501, exec, wait, command, path: "/bin" });
    expect(waits).toHaveLength(2);
  });

  test("Linux: a systemd user unit, with specifiers and variables escaped", () => {
    const { calls, exec } = recorder();
    installDaemon({ platform: "linux", home, uid: 1000, exec, command, path: "/bin" });
    const file = join(home, ".config/systemd/user/chealt-harness-daemon.service");
    const unit = readFileSync(file, "utf8");
    expect(unit).toContain(
      'ExecStart="/usr/bin/node" "/opt/a & b/cli.js" "daemon" "--root" "/work/100%% $$HOME"\n'
    );
    expect(unit).toContain('Environment="PATH=/bin"');
    expect(calls.at(-1)).toBe("systemctl --user enable --now chealt-harness-daemon.service");

    expect(uninstallDaemon({ platform: "linux", home, uid: 1000, exec })).toContain("removed");
    expect(existsSync(file)).toBe(false);
  });

  test("says what failed, and which platforms it supports", () => {
    const { exec } = recorder("enable");
    expect(() =>
      installDaemon({ platform: "linux", home, uid: 1, exec, command, wait: () => {} })
    ).toThrow("enable --now chealt-harness-daemon.service failed: no bus");
    expect(() => installDaemon({ platform: "win32", home, uid: 1, exec, command })).toThrow(
      "supports macOS and Linux"
    );
    expect(uninstallDaemon({ platform: "darwin", home, uid: 1, exec })).toBe(
      "The daemon isn't installed."
    );
  });
});
