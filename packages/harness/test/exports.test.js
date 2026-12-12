import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as harness from "../index.js";
import * as log from "@chealt/harness/log";
import * as manager from "@chealt/harness/manager";
import * as sqliteStore from "@chealt/harness/sqlite-store";
import * as store from "@chealt/harness/store";

describe("@chealt/harness", () => {
  test("keeps its public exports", () => {
    expect(Object.keys(harness).sort()).toEqual([
      "AGENT_CONFIG_PATH",
      "DEFAULT_DATABASE_PATH",
      "DEFAULT_STORE_DIRECTORY",
      "DurableSessionManager",
      "HARNESS_CONFIG_ENTRY",
      "INTERRUPTED_TOOL_RESULT",
      "JsonlSessionStore",
      "MemorySessionStore",
      "PREFIX",
      "PROJECT_CONFIG_PATH",
      "SqliteSessionStore",
      "THINKING_LEVELS",
      "assertSessionId",
      "createHarnessLogger",
      "filterToolNames",
      "interruptedToolCalls",
      "loadHarnessConfig",
      "mergeHarnessConfig",
      "needsResume",
      "openDurableHarness",
      "persistedToolsConfig",
      "repairInterruptedToolCalls",
      "validateHarnessConfig",
    ]);
  });

  test("keeps its subpath exports", () => {
    expect(Object.keys(store).sort()).toEqual([
      "JsonlSessionStore",
      "MemorySessionStore",
      "assertSessionId",
    ]);
    expect(Object.keys(sqliteStore)).toEqual(["SqliteSessionStore"]);
    expect(Object.keys(manager)).toEqual(["DurableSessionManager"]);
    expect(Object.keys(log).sort()).toEqual(["PREFIX", "createHarnessLogger"]);
  });

  test("keeps the chealt-harness bin", () => {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(manifest.bin).toEqual({ "chealt-harness": "src/cli.js" });
  });
});
