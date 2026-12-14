import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createMemorySyncServer,
  resolveSyncConfig,
  saveSyncCredentials,
  SYNC_CREDENTIALS_PATH,
} from "../index.js";
import { loginToSync } from "../src/machine-login.js";

const URL_BASE = "https://sync.test";

const withAgentDir = async (run) => {
  const agentDir = mkdtempSync(join(tmpdir(), "login-"));
  try {
    await run(agentDir);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
};

const approvingServer = (token) => async (url) =>
  String(url).endsWith("/v1/auth/device")
    ? Response.json({ deviceCode: "dc", userCode: "A", interval: 0 })
    : Response.json(token);

describe("login", () => {
  test("stores the user id and device id with the token", async () => {
    await withAgentDir(async (agentDir) => {
      const result = await loginToSync({
        agentDir,
        url: URL_BASE,
        env: {},
        fetch: approvingServer({ token: "chs_x", tokenId: "t1", userId: "u1", deviceId: 3 }),
      });
      expect(result).toMatchObject({ url: URL_BASE, userId: "u1", deviceId: 3 });
      const path = join(agentDir, SYNC_CREDENTIALS_PATH);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
        url: URL_BASE,
        token: "chs_x",
        userId: "u1",
        deviceId: 3,
      });
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(resolveSyncConfig({ agentDir, env: {} })).toEqual({
        url: URL_BASE,
        token: "chs_x",
        userId: "u1",
        deviceId: 3,
      });
    });
  });

  test("publishes the device's prekey bundle", async () => {
    await withAgentDir(async (agentDir) => {
      const server = createMemorySyncServer({ token: "chs_x" });
      const login = approvingServer({ token: "chs_x", tokenId: "t1", userId: "u1", deviceId: 3 });
      const result = await loginToSync({
        agentDir,
        url: URL_BASE,
        env: {},
        fetch: (url, init) =>
          String(url).includes("/v1/prekeys/")
            ? server.fetch(new Request(url, init))
            : login(url, init),
      });
      expect(result.prekeys).toEqual({ published: true, oneTimePrekeys: 100, added: 0 });
      expect(server.prekeys.get("u1").get("3").oneTimePrekeys).toHaveLength(100);
    });
  });

  test("a failed prekey publish doesn't fail the login", async () => {
    await withAgentDir(async (agentDir) => {
      const result = await loginToSync({
        agentDir,
        url: URL_BASE,
        env: {},
        fetch: approvingServer({ token: "chs_x", tokenId: "t1", userId: "u1", deviceId: 3 }),
      });
      expect(result.prekeys.error).toBeInstanceOf(Error);
      expect(resolveSyncConfig({ agentDir, env: {} })).toMatchObject({ userId: "u1" });
    });
  });

  test("an older server without them stores the token alone", async () => {
    await withAgentDir(async (agentDir) => {
      await loginToSync({
        agentDir,
        url: URL_BASE,
        env: {},
        fetch: approvingServer({ token: "chs_x", tokenId: "t1" }),
      });
      expect(resolveSyncConfig({ agentDir, env: {} })).toEqual({ url: URL_BASE, token: "chs_x" });
    });
  });

  test("the stored ids belong to the stored token only", async () => {
    await withAgentDir(async (agentDir) => {
      saveSyncCredentials(agentDir, { url: URL_BASE, token: "stored", userId: "u1", deviceId: 2 });
      expect(resolveSyncConfig({ agentDir, env: { CHEALT_SYNC_TOKEN: "other" } })).toEqual({
        url: URL_BASE,
        token: "other",
      });
    });
  });
});
