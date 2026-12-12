import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveHarness } from "../src/bun.js";

describe("serveHarness", () => {
  test("binds to localhost and keeps sessions in SQLite", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "harness-server-bun-"));
    const { url, server, stop } = serveHarness({
      cwd,
      port: 0,
      token: "secret",
      databasePath: join(cwd, "harness.sqlite"),
    });
    try {
      expect(server.hostname).toBe("127.0.0.1");
      expect((await fetch(new URL("/sessions", url))).status).toBe(401);
      const response = await fetch(new URL("/sessions", url), {
        headers: { authorization: "Bearer secret" },
      });
      expect(await response.json()).toEqual([]);
    } finally {
      await stop();
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
