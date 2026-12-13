import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_UI_PORT, startLocalUi } from "../src/ui.js";

const FAKE_UI = `
Bun.serve({
  hostname: process.env.HOST,
  port: Number(process.env.PORT),
  fetch: async () => {
    const response = await fetch(new URL("/sessions", process.env.HARNESS_URL), {
      headers: { authorization: "Bearer " + process.env.HARNESS_TOKEN },
    });
    return new Response(String(response.status));
  },
});
`;

const temporaryProject = () => {
  const cwd = mkdtempSync(join(tmpdir(), "harness-ui-"));
  const agentDir = join(cwd, ".agent");
  mkdirSync(agentDir);
  const uiEntry = join(cwd, "entry.mjs");
  writeFileSync(uiEntry, FAKE_UI);
  return { cwd, agentDir, uiEntry, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
};

describe("startLocalUi", () => {
  test("runs the UI server against the local harness server", async () => {
    const { cwd, agentDir, uiEntry, cleanup } = temporaryProject();
    const uiPort = 20_000 + Math.floor(Math.random() * 20_000);
    const ui = await startLocalUi({ cwd, agentDir, uiEntry, uiPort, stdio: "ignore" });
    try {
      expect(ui.url).toBe(`http://127.0.0.1:${uiPort}/`);
      expect(await (await fetch(ui.url)).text()).toBe("200");
    } finally {
      await ui.close();
      cleanup();
    }
  });

  test("falls back to a free port when the default one is taken", async () => {
    const { cwd, agentDir, uiEntry, cleanup } = temporaryProject();
    // Hold the default port (another process may already hold it).
    let blocker;
    try {
      blocker = Bun.serve({
        hostname: "127.0.0.1",
        port: DEFAULT_UI_PORT,
        fetch: () => new Response("other"),
      });
    } catch {
      // Already taken by another process, which serves the test as well.
    }
    const ui = await startLocalUi({ cwd, agentDir, uiEntry, stdio: "ignore" });
    try {
      expect(Number(new URL(ui.url).port)).not.toBe(DEFAULT_UI_PORT);
      expect(await (await fetch(ui.url)).text()).toBe("200");
    } finally {
      await ui.close();
      blocker?.stop(true);
      cleanup();
    }
  });

  test("refuses a given port that is taken", async () => {
    const { cwd, agentDir, uiEntry, cleanup } = temporaryProject();
    const blocker = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("other"),
    });
    try {
      await expect(
        startLocalUi({ cwd, agentDir, uiEntry, uiPort: blocker.port, stdio: "ignore" })
      ).rejects.toThrow(`Port ${blocker.port} on 127.0.0.1 is already in use`);
    } finally {
      blocker.stop(true);
      cleanup();
    }
  });

  test("explains a missing UI build", async () => {
    const { cwd, agentDir, cleanup } = temporaryProject();
    try {
      await expect(
        startLocalUi({ cwd, agentDir, uiEntry: join(cwd, "missing.mjs") })
      ).rejects.toThrow("The UI is not built");
    } finally {
      cleanup();
    }
  });
});
