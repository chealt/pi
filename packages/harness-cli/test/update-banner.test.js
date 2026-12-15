import { describe, expect, test } from "bun:test";
import {
  STATUS,
  createUpdateBannerExtension,
  fetchLatestVersion,
  footerStatus,
  isNewer,
} from "../src/update-banner.js";

const setup = (latest) => {
  const handlers = {};
  const statuses = [];
  createUpdateBannerExtension({ currentVersion: "1.6.0", fetchLatest: async () => latest })({
    on: (event, handler) => (handlers[event] = handler),
  });
  const ctx = { ui: { setStatus: (key, text) => statuses.push([key, text]) } };
  return { handlers, statuses, ctx };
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

describe("footerStatus", () => {
  test("the version, and the update when one exists", () => {
    expect(footerStatus("1.6.0", "1.7.0")).toBe("v1.6.0 → 1.7.0 · /upgrade");
    expect(footerStatus("1.6.0", "1.6.0")).toBe("v1.6.0");
    expect(footerStatus("1.6.0", undefined)).toBe("v1.6.0");
  });
});

describe("createUpdateBannerExtension", () => {
  test("shows the version, then the update, in the footer", async () => {
    const { handlers, statuses, ctx } = setup("1.7.0");
    handlers.session_start({}, ctx);
    expect(statuses).toEqual([[STATUS, "v1.6.0"]]);
    await flush();
    expect(statuses.at(-1)).toEqual([STATUS, "v1.6.0 → 1.7.0 · /upgrade"]);
  });

  test("shows just the version after a prompt when up to date", async () => {
    const { handlers, statuses, ctx } = setup("1.6.0");
    handlers.agent_end({}, ctx);
    await flush();
    expect(statuses).toEqual([[STATUS, "v1.6.0"]]);
  });

  test("shows the version when the check fails", async () => {
    const { handlers, statuses, ctx } = setup(undefined);
    handlers.session_start({}, ctx);
    await flush();
    expect(statuses.at(-1)).toEqual([STATUS, "v1.6.0"]);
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
    const ctx = { ui: { setStatus: () => {} } };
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
