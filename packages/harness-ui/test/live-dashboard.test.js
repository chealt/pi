import { describe, expect, test } from "bun:test";
import { followDashboard } from "../src/scripts/live-dashboard.js";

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

const setup = ({ interval = 1_000_000, sessionDelay = 5, response } = {}) => {
  const container = { dataset: { liveDashboard: "/partials/dashboard" }, innerHTML: "old" };
  const requests = [];
  let handlers;
  const client = {
    subscribeSessions: (options) => {
      handlers = options;
      return { close: () => {} };
    },
  };
  const fetchImpl = async (url) => {
    requests.push(url);
    return response?.() ?? new Response(`render ${requests.length}`);
  };
  const doc = fakeDocument();
  const follow = followDashboard({ container, client, doc, fetchImpl, interval, sessionDelay });
  return { container, requests, doc, follow, handlers: () => handlers };
};

describe("followDashboard", () => {
  test("refreshes on an interval while visible, and when the page shows again", async () => {
    const { container, requests, doc, follow } = setup({ interval: 5 });
    await Bun.sleep(20);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests[0]).toBe("/partials/dashboard");
    expect(container.innerHTML).toStartWith("render ");

    doc.show("hidden");
    await Bun.sleep(5);
    const hidden = requests.length;
    await Bun.sleep(20);
    expect(requests.length).toBe(hidden);

    doc.show("visible");
    await Bun.sleep(0);
    expect(requests.length).toBe(hidden + 1);
    follow.stop();
  });

  test("refreshes once for session changes in quick succession", async () => {
    const { requests, follow, handlers } = setup();
    handlers().onConnectionChange(true);
    await Bun.sleep(15);
    // The first connection: the page is already fresh.
    expect(requests).toHaveLength(0);

    handlers().onSession({});
    handlers().onSession({});
    handlers().onSession({});
    await Bun.sleep(15);
    expect(requests).toHaveLength(1);

    // A reconnect catches up.
    handlers().onConnectionChange(false);
    handlers().onConnectionChange(true);
    await Bun.sleep(15);
    expect(requests).toHaveLength(2);
    follow.stop();
  });

  test("catches up when the first connection fails before opening", async () => {
    const { requests, follow, handlers } = setup();
    handlers().onConnectionChange(false);
    handlers().onConnectionChange(true);
    await Bun.sleep(15);
    expect(requests).toHaveLength(1);
    follow.stop();
  });

  test("keeps what is shown when the refresh fails or is sent to sign in", async () => {
    const { container, follow } = setup({
      response: () => new Response("error", { status: 500 }),
    });
    await follow.refresh();
    expect(container.innerHTML).toBe("old");
    follow.stop();

    const redirected = new Response("login");
    Object.defineProperty(redirected, "redirected", { value: true });
    const second = setup({ response: () => redirected });
    await second.follow.refresh();
    expect(second.container.innerHTML).toBe("old");
    second.follow.stop();
  });
});
