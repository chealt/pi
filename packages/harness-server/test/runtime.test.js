import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const RUNTIME_SPECIFIC = /from "(node:|bun:)|\bprocess\.|\bBun\./;

const files = ["../index.js", "../src/handler.js", "../src/observable-store.js"];

describe("runtime-agnostic handler", () => {
  test.each(files)("%s uses no runtime-specific APIs", (path) => {
    const code = readFileSync(new URL(path, import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
      ""
    );
    expect(code).not.toMatch(RUNTIME_SPECIFIC);
  });
});
