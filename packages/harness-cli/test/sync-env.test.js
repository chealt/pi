import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

// takeSyncEnv keeps its secrets for the process, so each case runs in a
// fresh one.
const run = (code, env) =>
  spawnSync(process.execPath, ["-e", code], {
    cwd: import.meta.dir,
    env: { PATH: process.env.PATH, ...env },
    encoding: "utf8",
  });

describe("takeSyncEnv", () => {
  test("hides the sync secrets from the process and its children, not from sync", () => {
    const result = run(
      `
      import { execSync } from "node:child_process";
      import { takeSyncEnv } from "../src/sync-env.js";
      const env = takeSyncEnv();
      process.env.CHEALT_SYNC_URL = "https://later.test";
      console.log(JSON.stringify({
        sync: [env.CHEALT_SYNC_TOKEN, env.ACTIONS_ID_TOKEN_REQUEST_URL, env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, env.CHEALT_SYNC_URL],
        process: [process.env.CHEALT_SYNC_TOKEN, process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN],
        child: execSync("echo \${CHEALT_SYNC_TOKEN:-none} \${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-none}").toString().trim(),
        again: takeSyncEnv().CHEALT_SYNC_TOKEN,
      }));
      `,
      {
        CHEALT_SYNC_TOKEN: "chs_secret",
        ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.test",
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc_secret",
      }
    );
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      sync: ["chs_secret", "https://oidc.test", "oidc_secret", "https://later.test"],
      process: [null, null],
      child: "none none",
      again: "chs_secret",
    });
  });
});
