/**
 * Keeps the session lists current without a reload: sessions started
 * elsewhere (the TUI, a PR review in CI) appear, and the others' status
 * follows. It subscribes to the API's session change stream
 * (`client.subscribeSessions`) and re-lists the sessions on each change.
 * Where the stream isn't available (or while it reconnects), it falls back
 * to asking for the sessions every `INTERVAL_MS` while the page is visible.
 * Either way it refreshes as soon as the page becomes visible again.
 */
import { createHarnessClient } from "@chealt/harness-ui-components/client";
import { filterByDevice, filterSessions, listItems } from "../lib/sessions.js";

const INTERVAL_MS = 10_000;

/** The device filter around `list`, if any: `{ device, devices }`. */
const filterAround = (list) => {
  const holder = list.closest?.("[data-session-device]");
  if (holder === undefined || holder === null) {
    return undefined;
  }
  return {
    device: holder.dataset.sessionDevice,
    devices: (holder.dataset.sessionDevices ?? "")
      .split(",")
      .filter(Boolean)
      .map((id) => ({ id })),
  };
};

/**
 * The items (from `listItems`) that `list` shows: those matching the
 * sessions page's filter around it (`data-session-filter`, JSON of
 * `sessionFilter`), else its device's, else all.
 */
const itemsFor = (list, items) => {
  const holder = list.closest?.("[data-session-filter]");
  if (holder !== undefined && holder !== null) {
    const { devices = [], ...filter } = JSON.parse(holder.dataset.sessionFilter || "{}");
    return filterSessions(items, filter, devices);
  }
  const filter = filterAround(list);
  return filter === undefined ? items : filterByDevice(items, filter.device, filter.devices);
};

/** How many sessions to ask for: more on the sessions page (`data-session-limit`). */
const limitFor = (doc) => {
  const limit = Number.parseInt(
    doc.querySelector?.("[data-session-limit]")?.dataset.sessionLimit ?? "",
    10
  );
  return Number.isInteger(limit) ? limit : undefined;
};

/**
 * Refresh `lists` (`<pi-session-list>` elements) from `client.listSessions`
 * on each change `client.subscribeSessions` reports, else every `interval`
 * ms while `doc` is visible, keeping each list's filter. Returns `stop()`.
 */
const followSessions = ({ lists, client, doc = document, interval = INTERVAL_MS }) => {
  let timer;
  let inFlight = false;
  let again = false;
  let streaming = false;
  const refresh = async () => {
    if (inFlight) {
      // A change arrived mid-request: list again once it's done.
      again = true;
      return;
    }
    inFlight = true;
    again = false;
    try {
      const limit = limitFor(doc);
      const items = listItems(await client.listSessions(limit === undefined ? {} : { limit }));
      for (const list of lists) {
        list.sync(itemsFor(list, items));
      }
    } catch {
      // Offline or signed out: the next refresh tries again.
    } finally {
      inFlight = false;
    }
    if (again) {
      await refresh();
    }
  };
  const schedule = () => {
    const poll = !streaming && doc.visibilityState !== "hidden";
    if (poll && timer !== undefined) {
      // Already polling: don't restart the interval, or repeated reconnect
      // errors would keep postponing the next refresh.
      return;
    }
    clearInterval(timer);
    timer = undefined;
    if (poll) {
      timer = setInterval(refresh, interval);
    }
  };
  const onVisibility = () => {
    schedule();
    if (doc.visibilityState !== "hidden") {
      refresh();
    }
  };
  doc.addEventListener("visibilitychange", onVisibility);
  const subscription = client.subscribeSessions?.({
    onSession: () => refresh(),
    onConnectionChange: (connected) => {
      streaming = connected;
      schedule();
      if (connected) {
        // Catch up on changes missed while disconnected.
        refresh();
      }
    },
    onUnavailable: () => {
      streaming = false;
      schedule();
    },
  });
  schedule();
  return {
    refresh,
    stop: () => {
      subscription?.close();
      clearInterval(timer);
      doc.removeEventListener("visibilitychange", onVisibility);
    },
  };
};

if (typeof document !== "undefined") {
  const lists = [...document.querySelectorAll("pi-session-list")];
  if (lists.length > 0) {
    followSessions({
      lists,
      client: createHarnessClient({ baseUrl: new URL("/api", location.href).href }),
    });
  }
}

export { followSessions };
