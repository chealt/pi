import { describe, expect, test } from "bun:test";
import { ago } from "../src/lib/ago.js";

describe("ago", () => {
  test("says how long ago a date was", () => {
    const now = Date.parse("2026-06-15T12:00:00Z");
    expect(ago(now - 3 * 3_600_000, now)).toBe("3h ago");
    expect(ago("2026-06-13T12:00:00Z", now)).toBe("2d ago");
    expect(ago(now, now)).toBe("just now");
    expect(ago(null, now)).toBe("never");
    expect(ago(undefined, now)).toBe("never");
    expect(ago("not a date", now)).toBe("never");
  });
});
