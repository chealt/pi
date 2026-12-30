import { afterEach, describe, expect, jest, test } from "bun:test";
import { followSessions } from "../src/scripts/live-sessions.js";

const fakeDocument = (visibilityState = "visible") => {
  const listeners = new Set();
  return {
    visibilityState,
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
    show(state) {
      this.visibilityState = state;
      for (const listener of listeners) {
        listener();
      }
    },
  };
};

afterEach(() => {
  jest.useRealTimers();
});

describe("followSessions", () => {
  test("refreshes the lists on an interval and when the page shows again", async () => {
    jest.useFakeTimers();
    const synced = [];
    const list = { sync: (items) => synced.push(items.map((item) => item.id)) };
    let calls = 0;
    const client = {
      listSessions: async () => {
        calls += 1;
        return [
          { id: "old", timestamp: "2026-01-01T00:00:00Z" },
          { id: "new", timestamp: "2026-01-02T00:00:00Z", running: true },
        ];
      },
    };
    const doc = fakeDocument();
    const follow = followSessions({ lists: [list], client, doc, interval: 5 });
    await jest.advanceTimersByTimeAsync(20);
    expect(calls).toBeGreaterThan(0);
    expect(synced[0]).toEqual(["new", "old"]);

    doc.show("hidden");
    await jest.advanceTimersByTimeAsync(5);
    const hiddenCalls = calls;
    await jest.advanceTimersByTimeAsync(20);
    expect(calls).toBe(hiddenCalls);

    doc.show("visible");
    await jest.advanceTimersByTimeAsync(0);
    expect(calls).toBe(hiddenCalls + 1);
    follow.stop();
  });

  test("counts running and waiting sessions in the nav, hidden at zero", async () => {
    const badge = (status) => ({
      dataset: { sessionBadge: status },
      hidden: true,
      textContent: "",
    });
    const [running, waiting] = [badge("running"), badge("waiting")];
    let sessions = [
      { id: "a", running: true },
      { id: "b", running: true },
      { id: "c", metadata: { waitingForUser: true } },
    ];
    const doc = {
      ...fakeDocument(),
      querySelectorAll: (selector) =>
        selector === "[data-session-badge]" ? [running, waiting] : [],
    };
    const follow = followSessions({
      lists: [],
      client: { listSessions: async () => sessions },
      doc,
    });
    await follow.refresh();
    expect([running.textContent, running.hidden]).toEqual(["2", false]);
    expect([waiting.textContent, waiting.hidden]).toEqual(["1", false]);
    sessions = [{ id: "a", running: true }];
    await follow.refresh();
    expect([running.textContent, running.hidden]).toEqual(["1", false]);
    expect(waiting.hidden).toBe(true);
    follow.stop();
  });

  test("keeps the sessions page's filter, and asks for its limit", async () => {
    const synced = [];
    const filter = { status: "running", devices: [] };
    const list = {
      closest: (selector) =>
        selector === "[data-session-filter]"
          ? { dataset: { sessionFilter: JSON.stringify(filter) } }
          : null,
      sync: (items) => synced.push(items.map((item) => item.id)),
    };
    const asked = [];
    const client = {
      listSessions: async (options) => {
        asked.push(options);
        return [
          { id: "done", timestamp: "2026-01-01T00:00:00Z" },
          { id: "busy", timestamp: "2026-01-02T00:00:00Z", running: true },
        ];
      },
    };
    const doc = {
      ...fakeDocument(),
      querySelector: (selector) =>
        selector === "[data-session-limit]" ? { dataset: { sessionLimit: "500" } } : null,
    };
    const follow = followSessions({ lists: [list], client, doc, interval: 1000 });
    await follow.refresh();
    expect(synced).toEqual([["busy"]]);
    expect(asked).toEqual([{ limit: 500 }]);
    follow.stop();
  });

  test("updates the sessions page's filter dropdowns as sessions change", async () => {
    const fakeSelect = () => {
      const select = {
        options: [],
        ownerDocument: {
          createElement: () => ({ value: "", textContent: "", selected: false }),
        },
        replaceChildren: (...options) => {
          select.options = options;
        },
      };
      return select;
    };
    const status = fakeSelect();
    const filter = { status: "finished", devices: [] };
    const holder = { dataset: { sessionFilter: JSON.stringify(filter) } };
    const doc = {
      ...fakeDocument(),
      querySelector: (selector) => {
        if (selector === "[data-session-limit]") {
          return { dataset: { sessionLimit: "500" } };
        }
        if (selector === "[data-session-filter]") {
          return holder;
        }
        if (selector === '[data-session-facet="status"]') {
          return status;
        }
        return null;
      },
    };
    const list = {
      closest: (selector) => (selector === "[data-session-filter]" ? holder : null),
      sync: () => {},
    };
    let running = false;
    const client = {
      listSessions: async () => [
        { id: "a", timestamp: "2026-01-01T00:00:00Z", running },
        { id: "b", timestamp: "2026-01-02T00:00:00Z", running: true },
      ],
    };
    const follow = followSessions({ lists: [list], client, doc, interval: 1000 });
    await follow.refresh();
    expect(
      status.options.map((option) => [option.value, option.textContent, option.selected])
    ).toEqual([
      ["", "Any", false],
      ["finished", "Finished (1)", true],
      ["running", "Running (1)", false],
    ]);

    running = true;
    await follow.refresh();
    expect(
      status.options.map((option) => [option.value, option.textContent, option.selected])
    ).toEqual([
      ["", "Any", false],
      ["running", "Running (2)", false],
      ["finished", "Finished (0)", true],
    ]);
    follow.stop();
  });

  test("keeps a filter choice the user hasn't submitted yet", async () => {
    const status = {
      value: "running",
      options: [],
      ownerDocument: {
        createElement: () => ({ value: "", textContent: "", selected: false }),
      },
      replaceChildren(...options) {
        status.options = options;
      },
    };
    const filter = { devices: [] };
    const holder = { dataset: { sessionFilter: JSON.stringify(filter) } };
    const doc = {
      ...fakeDocument(),
      querySelector: (selector) => {
        if (selector === "[data-session-limit]") {
          return { dataset: { sessionLimit: "500" } };
        }
        if (selector === "[data-session-filter]") {
          return holder;
        }
        if (selector === '[data-session-facet="status"]') {
          return status;
        }
        return null;
      },
    };
    const client = {
      listSessions: async () => [
        { id: "a", timestamp: "2026-01-01T00:00:00Z", running: true },
        { id: "b", timestamp: "2026-01-02T00:00:00Z" },
      ],
    };
    const follow = followSessions({ lists: [], client, doc, interval: 1000 });
    await follow.refresh();
    expect(status.options.map((option) => [option.value, option.selected])).toEqual([
      ["", false],
      ["finished", false],
      ["running", true],
    ]);
    follow.stop();
  });

  test("updates the running sessions count as sessions stop running", async () => {
    const count = { textContent: "" };
    const filter = { status: "running", devices: [] };
    const holder = { dataset: { sessionFilter: JSON.stringify(filter) } };
    const doc = {
      ...fakeDocument(),
      querySelector: (selector) => {
        if (selector === "[data-session-count]") {
          return count;
        }
        if (selector === "[data-session-filter]") {
          return holder;
        }
        return null;
      },
    };
    let running = true;
    const client = {
      listSessions: async () => [{ id: "a", timestamp: "2026-01-01T00:00:00Z", running }],
    };
    const follow = followSessions({ lists: [], client, doc, interval: 1000 });
    await follow.refresh();
    expect(count.textContent).toBe("1");

    running = false;
    await follow.refresh();
    expect(count.textContent).toBe("0");
    follow.stop();
  });

  test("keeps going when the API fails", async () => {
    const client = {
      listSessions: async () => {
        throw new Error("offline");
      },
    };
    const follow = followSessions({ lists: [], client, doc: fakeDocument(), interval: 1000 });
    await follow.refresh();
    follow.stop();
  });

  test("re-lists on each streamed change instead of polling", async () => {
    jest.useFakeTimers();
    let handlers;
    let closed = false;
    let calls = 0;
    const client = {
      listSessions: async () => {
        calls += 1;
        return [{ id: "a", timestamp: "2026-01-01T00:00:00Z" }];
      },
      subscribeSessions: (given) => {
        handlers = given;
        return { close: () => (closed = true) };
      },
    };
    const list = { sync: () => {} };
    const follow = followSessions({ lists: [list], client, doc: fakeDocument(), interval: 5 });
    handlers.onConnectionChange(true);
    await jest.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1); // catches up on connect
    await jest.advanceTimersByTimeAsync(25);
    expect(calls).toBe(1); // no polling while streaming

    handlers.onSession({ id: "a" });
    await jest.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);

    handlers.onConnectionChange(false);
    await jest.advanceTimersByTimeAsync(25);
    expect(calls).toBeGreaterThan(2); // polls while reconnecting
    follow.stop();
    expect(closed).toBe(true);
  });

  test("keeps polling through repeated reconnect errors", async () => {
    jest.useFakeTimers();
    let handlers;
    let calls = 0;
    const client = {
      listSessions: async () => {
        calls += 1;
        return [];
      },
      subscribeSessions: (given) => {
        handlers = given;
        return { close: () => {} };
      },
    };
    const follow = followSessions({ lists: [], client, doc: fakeDocument(), interval: 200 });
    handlers.onConnectionChange(true);
    await jest.advanceTimersByTimeAsync(0);
    const connected = calls;
    handlers.onConnectionChange(false);
    await jest.advanceTimersByTimeAsync(20);
    handlers.onConnectionChange(false);
    await jest.advanceTimersByTimeAsync(20);
    handlers.onConnectionChange(false);
    await jest.advanceTimersByTimeAsync(20);
    handlers.onConnectionChange(false);
    await jest.advanceTimersByTimeAsync(20);
    handlers.onConnectionChange(false);
    // Reconnect errors arrive more often than the interval; they must not
    // restart the poll timer each time.
    await jest.advanceTimersByTimeAsync(170);
    expect(calls).toBeGreaterThan(connected);
    follow.stop();
  });

  test("falls back to polling when the stream is unavailable", async () => {
    jest.useFakeTimers();
    let calls = 0;
    const client = {
      listSessions: async () => {
        calls += 1;
        return [];
      },
      subscribeSessions: ({ onUnavailable }) => {
        onUnavailable();
        return { close: () => {} };
      },
    };
    const follow = followSessions({ lists: [], client, doc: fakeDocument(), interval: 5 });
    await jest.advanceTimersByTimeAsync(25);
    expect(calls).toBeGreaterThan(0);
    follow.stop();
  });

  test("lists again when a change arrives mid-request", async () => {
    let calls = 0;
    let release;
    const client = {
      listSessions: () => {
        calls += 1;
        if (calls === 1) {
          return new Promise((resolve) => {
            release = () => resolve([]);
          });
        }
        return Promise.resolve([]);
      },
    };
    const follow = followSessions({ lists: [], client, doc: fakeDocument(), interval: 1000 });
    const first = follow.refresh();
    follow.refresh();
    expect(calls).toBe(1);
    release();
    await first;
    expect(calls).toBe(2);
    follow.stop();
  });
});
