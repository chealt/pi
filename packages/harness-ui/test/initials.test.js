import { describe, expect, test } from "bun:test";
import { initials } from "../src/lib/initials.js";

describe("initials", () => {
  test("takes the first letters of the first two words", () => {
    expect(initials("Ada Lovelace")).toBe("AL");
    expect(initials("ada.lovelace_byron")).toBe("AL");
  });

  test("takes the first two letters of one word", () => {
    expect(initials("ada")).toBe("AD");
    expect(initials("a")).toBe("A");
  });

  test("falls back to a question mark", () => {
    expect(initials(undefined)).toBe("?");
    expect(initials("  ")).toBe("?");
  });
});
