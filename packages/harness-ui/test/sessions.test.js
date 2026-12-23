import { describe, expect, test } from "bun:test";
import {
  deviceTabs,
  filterByDevice,
  filterSessions,
  listItems,
  pageTitle,
  sessionFacets,
  sessionFilter,
  waitingSessions,
} from "../src/lib/sessions.js";

describe("waitingSessions", () => {
  test("lists the sessions waiting for their user, linked and titled by their prompt", () => {
    expect(
      waitingSessions([
        {
          id: "asks",
          timestamp: "2026-01-02T00:00:00Z",
          updatedAt: "2026-01-02T00:05:00Z",
          prompt: "Fix it",
          metadata: { waitingForUser: true },
        },
        { id: "runs", running: true, metadata: { waitingForUser: true } },
        { id: "done", prompt: "Tidy" },
      ])
    ).toEqual([
      {
        id: "asks",
        title: "Fix it",
        url: "/sessions/asks",
        status: "waiting",
        updatedAt: "2026-01-02T00:05:00Z",
      },
    ]);
  });
});

describe("listItems", () => {
  test("marks a session whose last reply asks the user something as waiting", () => {
    const [item] = listItems([{ id: "a", metadata: { waitingForUser: true } }]);
    expect(item.status).toBe("waiting");
  });

  test("keeps a session's token use and cost from its metadata", () => {
    const usage = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 0.5 };
    const [withUsage, without] = listItems([
      { id: "a", timestamp: "2026-01-02T00:00:00.000Z", metadata: { usage } },
      { id: "b", timestamp: "2026-01-01T00:00:00.000Z" },
    ]);
    expect(withUsage.usage).toEqual(usage);
    expect(without).not.toHaveProperty("usage");
  });

  test("titles sessions by their first prompt, else when they started", () => {
    const items = listItems([
      { id: "a", timestamp: "2026-01-02T03:04:00.000Z", prompt: "Fix the bug" },
      { id: "b", timestamp: "2026-02-02T10:30:00.000Z" },
    ]);
    expect(items).toEqual([
      {
        id: "b",
        // "2 Feb 2026, 10:30" or "2 Feb 2026 at 10:30", by ICU version.
        title: expect.stringMatching(/^2 Feb 2026(,| at) 10:30$/),
        timestamp: "2026-02-02T10:30:00.000Z",
        detail: "local",
        status: "finished",
        device: null,
        prompt: undefined,
        cwd: undefined,
        source: "local",
        repo: undefined,
      },
      {
        id: "a",
        title: "Fix the bug",
        timestamp: "2026-01-02T03:04:00.000Z",
        detail: "local",
        status: "finished",
        device: null,
        prompt: "Fix the bug",
        cwd: undefined,
        source: "local",
        repo: undefined,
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
  test("is the session's title, else the page's name", () => {
    expect(pageTitle({ id: "a", title: "Fix the bug" })).toBe("Fix the bug");
    expect(pageTitle({ id: "a" })).toBe("Session");
    expect(pageTitle(undefined)).toBe("Session");
  });
});

describe("the sessions page filter", () => {
  const items = listItems([
    {
      id: "ci-review",
      timestamp: "2026-01-03T00:00:00Z",
      prompt: "Review the pull request",
      cwd: "/home/runner/work/pi/pi",
      metadata: { origin: { runtime: "github-actions", repo: "chealt/pi" } },
    },
    {
      id: "ci-other",
      timestamp: "2026-01-02T00:00:00Z",
      prompt: "Check the CSS",
      running: true,
      metadata: { origin: { runtime: "github-actions", repo: "chealt/ev-maps" } },
    },
    {
      id: "laptop",
      timestamp: "2026-01-01T00:00:00Z",
      prompt: "Fix THE bug",
      cwd: "/Users/me/pi",
      tokenId: "t1",
    },
  ]);
  const ids = (list) => list.map((item) => item.id);

  test("listItems says where each session ran", () => {
    expect(items.map((item) => item.detail)).toEqual([
      "github-actions · chealt/pi · /home/runner/work/pi/pi",
      "github-actions · chealt/ev-maps",
      "local · /Users/me/pi",
    ]);
  });

  test("sessionFilter reads the query, leaving out empty values and all devices", () => {
    expect(
      sessionFilter(new URLSearchParams("q=+bug+&status=&source=local&device=all&repo=chealt/pi"))
    ).toEqual({
      q: "bug",
      status: undefined,
      source: "local",
      repo: "chealt/pi",
      device: undefined,
    });
    expect(sessionFilter(new URLSearchParams("q=all")).q).toBe("all");
  });

  test("filterSessions matches text in any case, and exact status, source, repo and device", () => {
    expect(ids(filterSessions(items, {}))).toEqual(["ci-review", "ci-other", "laptop"]);
    expect(ids(filterSessions(items, { q: "the bug" }))).toEqual(["laptop"]);
    expect(ids(filterSessions(items, { q: "RUNNER" }))).toEqual(["ci-review"]);
    expect(ids(filterSessions(items, { q: "ev-maps" }))).toEqual(["ci-other"]);
    expect(ids(filterSessions(items, { status: "running" }))).toEqual(["ci-other"]);
    expect(ids(filterSessions(items, { source: "github-actions", repo: "chealt/pi" }))).toEqual([
      "ci-review",
    ]);
    expect(ids(filterSessions(items, { device: "t1" }, [{ id: "t1" }]))).toEqual(["laptop"]);
    expect(ids(filterSessions(items, { q: "nothing" }))).toEqual([]);
  });

  test("sessionFacets counts each value, most sessions first", () => {
    expect(sessionFacets(items)).toEqual({
      status: [
        { value: "finished", count: 2 },
        { value: "running", count: 1 },
      ],
      source: [
        { value: "github-actions", count: 2 },
        { value: "local", count: 1 },
      ],
      repo: [
        { value: "chealt/ev-maps", count: 1 },
        { value: "chealt/pi", count: 1 },
      ],
    });
  });
});
