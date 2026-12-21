/**
 * Keeps the session lists current without a reload: sessions started
 * elsewhere (the TUI, a PR review in CI) appear, and the others' status
 * follows. It asks the API for the sessions every `INTERVAL_MS` while the
 * page is visible, and as soon as it becomes visible again.
 */
import { createHarnessClient } from "@chealt/harness-ui-components/client";
import { filterByDevice, listItems } from "../lib/sessions.js";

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

/** The items (from `listItems`) that `list` shows: all, or only its device's. */
const itemsFor = (list, items) => {
  const filter = filterAround(list);
  return filter === undefined ? items : filterByDevice(items, filter.device, filter.devices);
};

/**
 * Refresh `lists` (`<pi-session-list>` elements) from `client.listSessions`
 * every `interval` ms while `doc` is visible, keeping each list's device
 * filter. Returns `stop()`.
 */
const followSessions = ({ lists, client, doc = document, interval = INTERVAL_MS }) => {
  let timer;
  let inFlight = false;
  const refresh = async () => {
    if (inFlight) {
      return;
    }
    inFlight = true;
    try {
      const items = listItems(await client.listSessions());
      for (const list of lists) {
        list.sync(itemsFor(list, items));
      }
    } catch {
      // Offline or signed out: the next refresh tries again.
    } finally {
      inFlight = false;
    }
  };
  const schedule = () => {
    clearInterval(timer);
    timer = undefined;
    if (doc.visibilityState !== "hidden") {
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
  schedule();
  return {
    refresh,
    stop: () => {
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
