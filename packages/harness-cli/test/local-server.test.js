import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteSessionStore } from "@chealt/harness-store";
import { startLocalServer } from "../src/local-server.js";

const temporaryProject = () => {
  const cwd = mkdtempSync(join(tmpdir(), "harness-local-server-"));
  const agentDir = join(cwd, ".agent");
  mkdirSync(agentDir);
  return { cwd, agentDir, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
};

describe("startLocalServer", () => {
  test("serves the CLI's store on localhost with a generated token", async () => {
    const { cwd, agentDir, cleanup } = temporaryProject();
    mkdirSync(join(agentDir, "harness"));
    const store = new SqliteSessionStore(join(agentDir, "harness/harness.sqlite"));
    store.write("existing", [{ type: "session", id: "existing", cwd }]);
    store.close();
    const { url, token, close } = startLocalServer({ cwd, agentDir });
    try {
      expect(new URL(url).hostname).toBe("127.0.0.1");
      expect(new URL(url).port).not.toBe("");
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect((await fetch(new URL("/sessions", url))).status).toBe(401);
      const response = await fetch(new URL("/sessions", url), {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.status).toBe(200);
      const sessions = await response.json();
      expect(JSON.stringify(sessions)).toContain("existing");
    } finally {
      await close();
      cleanup();
    }
  });

  test("uses a given port and token", async () => {
    const { cwd, agentDir, cleanup } = temporaryProject();
    const first = startLocalServer({ cwd, agentDir, token: "a" });
    const port = Number(new URL(first.url).port);
    await first.close();
    const { url, token, close } = startLocalServer({ cwd, agentDir, port, token: "secret" });
    try {
      expect(token).toBe("secret");
      expect(Number(new URL(url).port)).toBe(port);
    } finally {
      await close();
      cleanup();
    }
  });
});
