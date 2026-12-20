import { describe, expect, test } from "bun:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  HARNESS_CONFIG_ENTRY,
  filterToolNames,
  mergeHarnessConfig,
  persistedToolsConfig,
  validateHarnessConfig,
} from "../src/config.js";

describe("validateHarnessConfig", () => {
  test("accepts a full config", () => {
    const config = {
      model: "anthropic/claude",
      thinking: "xhigh",
      branchUpdate: "merge",
      tools: { allow: ["read"], deny: ["bash"] },
    };
    expect(validateHarnessConfig(config)).toBe(config);
  });

  test.each(["rebase", "merge", false])("accepts branchUpdate %j", (branchUpdate) => {
    expect(validateHarnessConfig({ branchUpdate })).toEqual({ branchUpdate });
  });

  test("treats undefined as empty", () => {
    expect(validateHarnessConfig(undefined)).toEqual({});
  });

  test.each([
    [[], "must be an object"],
    [{ models: "x" }, 'unknown key "models"'],
    [{ model: "" }, "model must be"],
    [{ thinking: "huge" }, "thinking must be one of off, minimal"],
    [{ branchUpdate: "squash" }, "branchUpdate must be"],
    [{ branchUpdate: true }, "branchUpdate must be"],
    [{ tools: [] }, "tools must be an object"],
    [{ tools: { only: [] } }, 'unknown key "tools.only"'],
    [{ tools: { allow: "read" } }, "tools.allow must be an array"],
    [{ tools: { deny: [1] } }, "tools.deny must be an array"],
  ])("rejects %j", (config, message) => {
    expect(() => validateHarnessConfig(config, "test.json")).toThrow(message);
  });

  test("names the source", () => {
    expect(() => validateHarnessConfig({ thinking: "x" }, "a.json")).toThrow(/^a\.json:/);
  });
});

describe("mergeHarnessConfig", () => {
  test("later configs override earlier ones per key", () => {
    expect(
      mergeHarnessConfig(
        {
          model: "a",
          thinking: "low",
          branchUpdate: "rebase",
          tools: { allow: ["read"], deny: ["bash"] },
        },
        { model: "b", branchUpdate: false, tools: { deny: ["write"] } },
        undefined,
        { thinking: undefined }
      )
    ).toEqual({
      model: "b",
      thinking: "low",
      branchUpdate: false,
      tools: { allow: ["read"], deny: ["write"] },
    });
  });

  test("returns an empty config for nothing", () => {
    expect(mergeHarnessConfig()).toEqual({});
  });
});

describe("filterToolNames", () => {
  const available = ["read", "bash", "edit", "write", "grep"];

  test("keeps the defaults without a config", () => {
    expect(filterToolNames({ available, defaults: ["read", "bash"] })).toEqual(["read", "bash"]);
  });

  test("uses the allow list instead of the defaults", () => {
    expect(
      filterToolNames({ available, defaults: ["read"], tools: { allow: ["grep", "edit"] } })
    ).toEqual(["grep", "edit"]);
  });

  test("removes denied and unknown tools", () => {
    expect(
      filterToolNames({
        available,
        defaults: ["read", "bash"],
        tools: { allow: ["read", "bash", "nope", "read"], deny: ["bash"] },
      })
    ).toEqual(["read"]);
    expect(filterToolNames({ available, tools: { deny: ["bash", "grep"] } })).toEqual([
      "read",
      "edit",
      "write",
    ]);
  });
});

describe("persistedToolsConfig", () => {
  test("reads the last recorded tools config", () => {
    const manager = SessionManager.inMemory("/tmp/project");
    expect(persistedToolsConfig(manager)).toBeUndefined();
    manager.appendCustomEntry(HARNESS_CONFIG_ENTRY, { tools: { allow: ["read"] } });
    manager.appendCustomEntry("other", { tools: { allow: ["bash"] } });
    manager.appendCustomEntry(HARNESS_CONFIG_ENTRY, { tools: { deny: ["bash"] } });
    expect(persistedToolsConfig(manager)).toEqual({ deny: ["bash"] });
  });
});
