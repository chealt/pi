import { describe, expect, test } from "bun:test";
import {
  WIDGET,
  bannerLines,
  createUpdateBannerExtension,
  fetchLatestVersion,
  isNewer,
} from "../src/update-banner.js";

const setup = (latest) => {
  const handlers = {};
  const widgets = [];
  createUpdateBannerExtension({ currentVersion: "1.6.0", fetchLatest: async () => latest })({
    on: (event, handler) => (handlers[event] = handler),
  });
  const ctx = { ui: { setWidget: (key, lines) => widgets.push([key, lines]) } };
  return { handlers, widgets, ctx };
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("isNewer", () => {
  test("compares semver", () => {
    expect(isNewer("1.6.1", "1.6.0")).toBe(true);
    expect(isNewer("2.0.0", "1.10.0")).toBe(true);
    expect(isNewer("1.6.0", "1.6.0")).toBe(false);
    expect(isNewer("1.5.9", "1.6.0")).toBe(false);
  });
});

describe("bannerLines", () => {
  test("only when an update exists", () => {
    expect(bannerLines("1.6.0", "1.7.0")?.[0]).toContain("1.6.0 → 1.7.0");
    expect(bannerLines("1.6.0", "1.7.0")?.[0]).toContain("/upgrade");
    expect(bannerLines("1.6.0", "1.6.0")).toBeUndefined();
    expect(bannerLines("1.6.0", undefined)).toBeUndefined();
  });
});

describe("createUpdateBannerExtension", () => {
  test("renders the banner on startup when an update exists", async () => {
    const { handlers, widgets, ctx } = setup("1.7.0");
    handlers.session_start({}, ctx);
    await flush();
    expect(widgets).toHaveLength(1);
    expect(widgets[0][0]).toBe(WIDGET);
    expect(widgets[0][1][0]).toContain("1.7.0");
  });

  test("clears the banner after a prompt when up to date", async () => {
    const { handlers, widgets, ctx } = setup("1.6.0");
    handlers.agent_end({}, ctx);
    await flush();
    expect(widgets).toEqual([[WIDGET, undefined]]);
  });

  test("leaves the banner alone when the check fails", async () => {
    const { handlers, widgets, ctx } = setup(undefined);
    handlers.session_start({}, ctx);
    await flush();
    expect(widgets).toEqual([]);
  });
});

describe("fetchLatestVersion", () => {
  test("reads the version and survives errors", async () => {
    const ok = async () => ({ ok: true, json: async () => ({ version: "9.9.9" }) });
    expect(await fetchLatestVersion({ fetchImpl: ok })).toBe("9.9.9");
    expect(await fetchLatestVersion({ fetchImpl: async () => ({ ok: false }) })).toBeUndefined();
    expect(
      await fetchLatestVersion({
        fetchImpl: async () => {
          throw new Error("offline");
        },
      })
    ).toBeUndefined();
  });
});

describe("throttling", () => {
  test("checks npm at most once per interval", async () => {
    const handlers = {};
    let calls = 0;
    let time = 0;
    createUpdateBannerExtension({
      currentVersion: "1.6.0",
      fetchLatest: async () => ((calls += 1), "1.7.0"),
      interval: 1000,
      now: () => time,
    })({ on: (event, handler) => (handlers[event] = handler) });
    const ctx = { ui: { setWidget: () => {} } };
    handlers.session_start({}, ctx);
    handlers.agent_end({}, ctx);
    time = 999;
    handlers.agent_end({}, ctx);
    expect(calls).toBe(1);
    time = 1000;
    handlers.agent_end({}, ctx);
    expect(calls).toBe(2);
  });
});
