import { describe, expect, it } from "bun:test";

// The published package pins its @chealt dependencies to exact versions. A
// release that pinned a harness-sync without the `./login` export broke the
// CLI at startup, so make sure every entry point it imports resolves.
describe("workspace imports", () => {
  it("resolves the harness-sync entry points the CLI uses", async () => {
    const sync = await import("@chealt/harness-sync");
    const login = await import("@chealt/harness-sync/login");
    expect(typeof sync.forgetSyncCredentials).toBe("function");
    expect(typeof sync.syncDisabled).toBe("function");
    expect(typeof login.loginToSync).toBe("function");
  });
});
