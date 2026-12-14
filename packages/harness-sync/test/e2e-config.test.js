import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySessionStore } from "@chealt/harness-store/interface";
import { createSyncClient, saveSyncCredentials } from "../index.js";
import { resolveEncryptedSyncClient as resolveSyncClient } from "../signal.js";
import { createMemorySyncServer } from "../src/memory-server.js";

const URL_BASE = "https://sync.test";
const TOKEN = "secret";
const SESSION = "0198f3c2-aaaa-7bbb-8ccc-000000000001";
const SECRET_TEXT = "the launch codes are 0000";

const withAgentDir = async (run) => {
  const agentDir = mkdtempSync(join(tmpdir(), "e2e-config-"));
  try {
    await run(agentDir);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
};

const entries = () => [
  { type: "session", id: SESSION, cwd: "/home/me/project", version: 3 },
  {
    type: "message",
    id: "m1",
    parentId: null,
    message: { role: "user", content: [{ type: "text", text: SECRET_TEXT }] },
  },
];

describe("resolveSyncClient end-to-end encryption", () => {
  test("is off by default", async () => {
    await withAgentDir(async (agentDir) => {
      saveSyncCredentials(agentDir, { url: URL_BASE, token: TOKEN, userId: "alice", deviceId: 1 });
      const client = resolveSyncClient({ agentDir, env: {} });
      expect(client.publish).toBeUndefined();
    });
  });

  test("CHEALT_HARNESS_SYNC_E2E=1 encrypts with keys under <agentDir>/harness", async () => {
    await withAgentDir(async (agentDir) => {
      const server = createMemorySyncServer({ token: TOKEN });
      const fetch = (url, init) => server.fetch(new Request(url, init));
      saveSyncCredentials(agentDir, { url: URL_BASE, token: TOKEN, userId: "alice", deviceId: 1 });
      const client = resolveSyncClient({ agentDir, env: { CHEALT_HARNESS_SYNC_E2E: "1" }, fetch });
      await client.publish();
      await client.push(SESSION, entries());

      expect(existsSync(join(agentDir, "harness/device-keys.json"))).toBe(true);
      expect(existsSync(join(agentDir, "harness/session-keys.json"))).toBe(true);
      const raw = createSyncClient({ url: URL_BASE, token: TOKEN, fetch });
      const stored = new MemorySessionStore();
      await raw.pull(SESSION, stored);
      expect(stored.read(SESSION)).toHaveLength(2);
      expect(JSON.stringify(stored.read(SESSION))).not.toContain(SECRET_TEXT);

      const pulled = new MemorySessionStore();
      await client.pull(SESSION, pulled);
      expect(pulled.read(SESSION)).toEqual(entries());
    });
  });

  test("encrypt: true without a stored device id throws", async () => {
    await withAgentDir(async (agentDir) => {
      saveSyncCredentials(agentDir, { url: URL_BASE, token: TOKEN });
      expect(() => resolveSyncClient({ agentDir, env: {}, encrypt: true })).toThrow(/login/);
    });
  });
});
