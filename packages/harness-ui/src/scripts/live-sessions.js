/**
 * Keeps the session lists current without a reload: sessions started
 * elsewhere (the TUI, a PR review in CI) appear, and the others' status
 * follows. It subscribes to the API's session change stream
 * (`client.subscribeSessions`) and re-lists the sessions on each change.
 * Where the stream isn't available (or while it reconnects), it falls back
 * to asking for the sessions every `INTERVAL_MS` while the page is visible.
 * Either way it refreshes as soon as the page becomes visible again. The
 * nav's counts of running and waiting sessions follow them on every page.
 */
import { addUsage, SESSION_STATUS, usageLabel } from "@chealt/harness-ui-components";
import { createHarnessClient } from "@chealt/harness-ui-components/client";
import {
  deviceTabs,
  filterSessions,
  listItems,
  sessionFacets,
  UNKNOWN_DEVICE,
} from "../lib/sessions.js";

const INTERVAL_MS = 10_000;

/**
 * The items (from `listItems`) that `list` shows: those matching the
 * sessions page's filter around it (`data-session-filter`, JSON of
 * `sessionFilter`), else all.
 */
const itemsFor = (list, items) => {
  const holder = list.closest?.("[data-session-filter]");
  if (holder !== undefined && holder !== null) {
    const { devices = [], ...filter } = JSON.parse(holder.dataset.sessionFilter || "{}");
    return filterSessions(items, filter, devices);
  }
  return items;
};

const option = (doc, value, text, selected) => {
  const element = doc.createElement("option");
  element.value = value;
  element.textContent = text;
  element.selected = selected;
  return element;
};

const setOptions = (select, entries, selected) => {
  const doc = select.ownerDocument;
  // "Any status", "Any source", … as the page rendered it.
  const any = select.options?.[0]?.textContent.trim() ?? "Any";
  const options = [option(doc, "", any, selected === undefined)];
  for (const { value, label, count } of entries) {
    options.push(option(doc, value, `${label} (${count})`, value === selected));
  }
  select.replaceChildren(...options);
};

const withSelection = (entries, selected, labelFor) =>
  selected === undefined || entries.some((entry) => entry.value === selected)
    ? entries
    : [...entries, { value: selected, label: labelFor(selected), count: 0 }];

const statusLabel = (value) => SESSION_STATUS[value] ?? value;

/**
 * What a filter dropdown has selected: the user's choice, which they may not
 * have submitted yet, else the page's filter. `undefined` for "Any".
 */
const chosen = (select, fallback) =>
  typeof select.value === "string" ? select.value || undefined : fallback;

/**
 * Update the sessions page's filter dropdowns (status, source, repo and
 * device) with the current sessions: their options and counts follow the
 * sessions, keeping what is selected (submitted or not) even when its count
 * drops to zero.
 */
const updateFacets = (doc, items) => {
  const holder = doc.querySelector?.("[data-session-filter]");
  if (holder === undefined || holder === null) {
    return;
  }
  const { devices = [], ...filter } = JSON.parse(holder.dataset.sessionFilter || "{}");
  const facets = sessionFacets(items);
  for (const key of ["status", "source", "repo"]) {
    const select = doc.querySelector?.(`[data-session-facet="${key}"]`);
    if (select === undefined || select === null) {
      continue;
    }
    const labelFor = key === "status" ? statusLabel : (value) => value;
    const entries = facets[key].map(({ value, count }) => ({
      value,
      label: labelFor(value),
      count,
    }));
    const selected = chosen(select, filter[key]);
    setOptions(select, withSelection(entries, selected, labelFor), selected);
  }
  const deviceSelect = doc.querySelector?.('[data-session-facet="device"]');
  if (deviceSelect !== undefined && deviceSelect !== null) {
    const tabs = deviceTabs(items, devices, filter.device ?? "all").slice(1);
    const entries = tabs.map(({ id, label, count }) => ({ value: id, label, count }));
    const labelFor = (value) => {
      if (value === UNKNOWN_DEVICE) {
        return "Unknown";
      }
      const device = devices.find((device) => device.id === value);
      return device === undefined ? value : (device.label ?? `Device ${device.device_id}`);
    };
    const selected = chosen(deviceSelect, filter.device);
    setOptions(deviceSelect, withSelection(entries, selected, labelFor), selected);
  }
};

/**
 * Updates the page's summary, if any: how many sessions match its filter
 * (`data-session-count`) of all (`data-session-total`), and what those used
 * together (`data-session-usage`).
 */
const updateSummary = (doc, items) => {
  const find = (name) => doc.querySelector?.(`[data-session-${name}]`) ?? undefined;
  const holder = find("filter");
  const { devices = [], ...filter } = JSON.parse(holder?.dataset.sessionFilter || "{}");
  const shown = filterSessions(items, filter, devices);
  const usage = shown.reduce((total, item) => addUsage(total, item.usage), undefined);
  for (const [name, text] of [
    ["count", String(shown.length)],
    ["total", String(items.length)],
    ["usage", usage === undefined ? "" : usageLabel(usage)],
  ]) {
    const element = find(name);
    if (element !== undefined) {
      element.textContent = text;
    }
  }
};

/** Updates the nav's session counts by status (`data-session-badge`), hidden at zero. */
const updateBadges = (doc, items) => {
  for (const badge of doc.querySelectorAll?.("[data-session-badge]") ?? []) {
    const count = items.filter((item) => item.status === badge.dataset.sessionBadge).length;
    badge.textContent = String(count);
    badge.hidden = count === 0;
  }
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
      updateFacets(doc, items);
      updateSummary(doc, items);
      updateBadges(doc, items);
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
      refresh();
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
  if (lists.length > 0 || document.querySelector("[data-session-badge]") !== null) {
    followSessions({
      lists,
      client: createHarnessClient({ baseUrl: new URL("/api", location.href).href }),
    });
  }
}

export { followSessions };
