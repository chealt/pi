import { describe, expect, test } from "bun:test";
import { DEFAULT_LANGUAGE, languageOf } from "../src/lib/language.js";

describe("language", () => {
  test("keeps a known language and falls back otherwise", () => {
    expect(languageOf("en")).toBe("en");
    expect(languageOf("xx")).toBe(DEFAULT_LANGUAGE);
    expect(languageOf(undefined)).toBe(DEFAULT_LANGUAGE);
  });
});
