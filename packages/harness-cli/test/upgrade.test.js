import { describe, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
  createUpgradeAction,
  createUpgradeExtension,
  installCommand,
  restartArguments,
  runInBackground,
} from "../src/upgrade.js";

const fakeChild = (code) => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  queueMicrotask(() => {
    child.stderr.emit("data", "boom");
    child.emit("close", code);
  });
  return child;
};

describe("installCommand", () => {
  test("uses npm or bun global install", () => {
    expect(installCommand({ runtime: "npm" })).toEqual({
      command: "npm",
      args: ["install", "--global", "@chealt/harness-cli@latest"],
    });
    expect(installCommand({ runtime: "bun" })).toEqual({
      command: "bun",
      args: ["add", "--global", "@chealt/harness-cli@latest"],
    });
  });
});

describe("restartArguments", () => {
  test("reopens the same session and cwd with --resume, keeping other flags", () => {
    const args = restartArguments({
      argv: ["--model", "a/b", "--session", "old", "--cwd", "x", "--resume", "--approve", "hi"],
      sessionId: "s1",
      cwd: "/proj",
      valueFlags: new Set(["--model"]),
    });
    expect(args).toEqual([
      "--model",
      "a/b",
      "--approve",
      "--session",
      "s1",
      "--cwd",
      "/proj",
      "--resume",
    ]);
  });
});

describe("runInBackground", () => {
  test("resolves on success and rejects with output on failure", async () => {
    const spawnProcess = mock(() => fakeChild(0));
    await runInBackground({ command: "npm", args: ["i"] }, { spawnProcess });
    expect(spawnProcess.mock.calls[0].slice(0, 2)).toEqual(["npm", ["i"]]);
    await expect(
      runInBackground({ command: "npm", args: ["i"] }, { spawnProcess: () => fakeChild(1) })
    ).rejects.toThrow("exited with 1: boom");
  });
});

const setup = (install) => {
  let handler;
  const restart = mock();
  const exitHandlers = [];
  createUpgradeExtension({
    argv: ["--approve"],
    install,
    restart,
    onExit: (fn) => exitHandlers.push(fn),
  })({ registerCommand: (_name, command) => (handler = command.handler) });
  const ctx = {
    cwd: "/proj",
    sessionManager: { getSessionId: () => "s1" },
    ui: { notify: mock(), setStatus: mock() },
    shutdown: mock(),
  };
  return { run: () => handler("", ctx), ctx, restart, exitHandlers };
};

describe("/upgrade", () => {
  test("restarts on the same session after a successful install", async () => {
    const install = mock(async () => {});
    const { run, ctx, restart, exitHandlers } = setup(install);
    await run();
    expect(install).toHaveBeenCalled();
    expect(ctx.shutdown).toHaveBeenCalled();
    exitHandlers.forEach((fn) => fn());
    expect(restart).toHaveBeenCalledWith([
      "--approve",
      "--session",
      "s1",
      "--cwd",
      "/proj",
      "--resume",
    ]);
    expect(ctx.ui.setStatus.mock.calls).toEqual([
      ["harness-upgrade", "Upgrading @chealt/harness-cli…"],
      ["harness-upgrade", "Upgraded; restarting…"],
    ]);
  });

  test("/upgrade show-changes lists changes instead of installing", async () => {
    const install = mock(async () => {});
    let handler;
    const listChanges = mock(async () => {});
    createUpgradeExtension({ install, showChanges: listChanges })({
      registerCommand: (_name, command) => (handler = command.handler),
    });
    const ctx = { ui: { notify: mock(), setStatus: mock() }, shutdown: mock() };
    await handler("show-changes", ctx);
    expect(listChanges).toHaveBeenCalledWith(ctx);
    expect(install).not.toHaveBeenCalled();
    expect(ctx.shutdown).not.toHaveBeenCalled();
  });

  test("keeps the session and reports a failed install", async () => {
    const { run, ctx, exitHandlers } = setup(async () => {
      throw new Error("no network");
    });
    await run();
    expect(ctx.shutdown).not.toHaveBeenCalled();
    expect(exitHandlers).toHaveLength(0);
    expect(ctx.ui.notify).toHaveBeenLastCalledWith("Upgrade failed: no network", "error");
    expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("harness-upgrade", undefined);
  });
});

describe("createUpgradeAction", () => {
  const context = () => ({
    cwd: "/proj",
    sessionManager: { getSessionId: () => "s1" },
    ui: { notify: mock(), setStatus: mock() },
    shutdown: mock(),
  });

  test("installs and restarts on the same session", async () => {
    const install = mock(async () => {});
    const restart = mock();
    const exitHandlers = [];
    const ctx = context();
    await createUpgradeAction({
      argv: [],
      install,
      restart,
      onExit: (fn) => exitHandlers.push(fn),
    })(ctx);
    expect(install).toHaveBeenCalled();
    expect(ctx.shutdown).toHaveBeenCalled();
    exitHandlers.forEach((fn) => fn());
    expect(restart).toHaveBeenCalledWith(["--session", "s1", "--cwd", "/proj", "--resume"]);
  });

  test("shows an error when the install fails", async () => {
    const ctx = context();
    const onExit = mock();
    await createUpgradeAction({
      argv: [],
      install: async () => {
        throw new Error("offline");
      },
      onExit,
    })(ctx);
    expect(ctx.ui.notify).toHaveBeenLastCalledWith("Upgrade failed: offline", "error");
    expect(ctx.shutdown).not.toHaveBeenCalled();
    expect(onExit).not.toHaveBeenCalled();
  });
});
