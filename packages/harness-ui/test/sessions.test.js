import { describe, expect, test } from "bun:test";
import { deviceTabs, filterByDevice, listItems, pageTitle } from "../src/lib/sessions.js";

describe("listItems", () => {
  test("titles sessions by date and time with the first prompt as subtitle", () => {
    const items = listItems([
      { id: "a", timestamp: "2026-01-02T03:04:00.000Z", prompt: "Fix the bug" },
      { id: "b", timestamp: "2026-02-02T10:30:00.000Z" },
    ]);
    expect(items).toEqual([
      {
        id: "b",
        title: "2 Feb 2026, 10:30",
        subtitle: undefined,
        status: "finished",
        device: null,
      },
      {
        id: "a",
        title: "2 Jan 2026, 03:04",
        subtitle: "Fix the bug",
        status: "finished",
        device: null,
      },
    ]);
  });
});

describe("devices", () => {
  const items = listItems([
    { id: "a", tokenId: "laptop" },
    { id: "b", tokenId: "laptop" },
    { id: "c", tokenId: "desktop" },
    { id: "d" },
    { id: "e", tokenId: "deleted" },
  ]);
  const devices = [
    { id: "laptop", label: "MacBook", device_id: 1, revoked_at: null },
    { id: "desktop", label: null, device_id: 2, revoked_at: null },
    { id: "idle", label: "Spare", device_id: 3, revoked_at: null },
    { id: "old", label: "Old", device_id: 4, revoked_at: 1 },
  ];
  const ids = (list) => list.map((item) => item.id);

  test("listItems carries each session's device", () => {
    expect(items.map((item) => item.device).toSorted()).toEqual(
      ["deleted", "desktop", "laptop", "laptop", null].toSorted()
    );
  });

  test("deviceTabs counts sessions per device, with All and Unknown", () => {
    expect(deviceTabs(items, devices, "desktop")).toEqual([
      { id: "all", label: "All", count: 5, selected: false },
      { id: "laptop", label: "MacBook", count: 2, selected: false },
      { id: "desktop", label: "Device 2", count: 1, selected: true },
      { id: "idle", label: "Spare", count: 0, selected: false },
      { id: "unknown", label: "Unknown", count: 2, selected: false },
    ]);
  });

  test("deviceTabs selects All by default and for an unknown selection", () => {
    const selected = (tabs) => tabs.filter((tab) => tab.selected).map((tab) => tab.id);
    expect(selected(deviceTabs(items, devices))).toEqual(["all"]);
    expect(selected(deviceTabs(items, devices, "nope"))).toEqual(["all"]);
    expect(deviceTabs([], [])).toEqual([{ id: "all", label: "All", count: 0, selected: true }]);
  });

  test("filterByDevice keeps one device's sessions, all, or those without a listed device", () => {
    expect(ids(filterByDevice(items, "laptop"))).toEqual(["a", "b"]);
    expect(ids(filterByDevice(items, "all"))).toEqual(ids(items));
    expect(ids(filterByDevice(items))).toEqual(ids(items));
    expect(ids(filterByDevice(items, "unknown", devices)).toSorted()).toEqual(["d", "e"]);
  });
});

describe("pageTitle", () => {
  test("is the page name and the subtitle separated by a dash", () => {
    expect(pageTitle({ id: "a", subtitle: "Fix the bug" })).toBe("Session - Fix the bug");
  });

  test("is the page name alone without a subtitle", () => {
    expect(pageTitle({ id: "a" })).toBe("Session");
    expect(pageTitle(undefined)).toBe("Session");
  });
});
