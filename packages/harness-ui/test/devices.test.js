import { describe, expect, test } from "bun:test";
import { deviceStatus } from "../src/lib/devices.js";

describe("deviceStatus", () => {
  const device = { revoked_at: null, running_sessions: 0, syncing: false };

  test("highlights running, then syncing devices", () => {
    expect(deviceStatus({ ...device, running_sessions: 2, syncing: true })).toBe("running");
    expect(deviceStatus({ ...device, syncing: true })).toBe("done");
    expect(deviceStatus(device)).toBe("finished");
  });

  test("a revoked device is revoked", () => {
    expect(deviceStatus({ ...device, revoked_at: 1, running_sessions: 1 })).toBe("interrupted");
  });
});
