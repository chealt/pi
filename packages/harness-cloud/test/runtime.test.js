import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const RUNTIME_SPECIFIC = /from "(node:|bun:)|\bprocess\.|\bBun\./;

const files = [
  "../src/auth.js",
  "../src/handler.js",
  "../src/session-log.js",
  "../src/session-object.js",
  "../src/worker.js",
];

describe("Workers-only code", () => {
  test.each(files)("%s uses no Bun or Node APIs", (path) => {
    const code = readFileSync(new URL(path, import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
      ""
    );
    expect(code).not.toMatch(RUNTIME_SPECIFIC);
  });
});
