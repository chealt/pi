import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { MemorySessionStore } from "@chealt/harness-store/interface";
import { openDurableHarness } from "../index.js";

const RUNTIME_SPECIFIC = /from "(node:|bun:)|\bprocess\.|\bBun\./;

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const files = [
  ...readdirSync(new URL("../src/", import.meta.url))
    .filter((name) => name.endsWith(".js"))
    .map((name) => `../src/${name}`),
  "../index.js",
  "../../harness-store/src/session-store.js",
];

describe("runtime-agnostic core", () => {
  test.each(files)("%s uses no runtime-specific APIs", (path) => {
    const code = read(path).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(code).not.toMatch(RUNTIME_SPECIFIC);
  });

  test("needs an injected cwd", async () => {
    await expect(openDurableHarness({ store: new MemorySessionStore() })).rejects.toThrow("cwd");
  });

  test("needs an injected store", async () => {
    await expect(openDurableHarness({ cwd: "/project" })).rejects.toThrow("store");
  });
});
