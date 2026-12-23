import { describe, expect, test } from "bun:test";

import { sign, verifySigned } from "../src/auth.js";

describe("verifySigned", () => {
  test("refuses a missing or empty secret, and accepts a signed value", async () => {
    const signed = await sign("test-secret", { user: "alice" });
    expect(await verifySigned("", signed)).toBeUndefined();
    expect(await verifySigned("   ", signed)).toBeUndefined();
    expect(await verifySigned(undefined, signed)).toBeUndefined();
    expect(await verifySigned("test-secret", signed)).toMatchObject({ user: "alice" });
  });
});
