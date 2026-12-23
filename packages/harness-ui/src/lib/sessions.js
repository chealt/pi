import { sessionStatus } from "@chealt/harness-ui-components";

/** A session timestamp as a short date and time, or undefined. */
const formatTimestamp = (timestamp) => {
  const date = new Date(timestamp ?? "");
  if (timestamp === undefined || Number.isNaN(date.getTime())) {
    return undefined;
  }
  return date.toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
};

/** A first prompt shortened to `length` characters, or undefined. */
const shorten = (text, length = 80) =>
  typeof text !== "string" || text === ""
    ? undefined
    : text.length > length
      ? `${text.slice(0, length - 1)}…`
      : text;

/** Where a session ran: its origin's runtime (e.g. `github-actions`), else `local`. */
const sessionSource = (session) => {
  const runtime = session.metadata?.origin?.runtime;
  return typeof runtime === "string" && runtime !== "" ? runtime : "local";
};

/**
 * The `SessionList.astro` items for `GET /sessions`, newest first, titled by
 * their first prompt, else when they started. Besides
 * what the list shows, each keeps what the sessions page filters on: the
 * whole `prompt`, `cwd`, `source` (`sessionSource`), `repo` and `device`.
 * A session whose metadata has its token use and cost has `usage`.
 */
const listItems = (sessions) =>
  [...sessions]
    .sort((a, b) => String(b.timestamp ?? "").localeCompare(String(a.timestamp ?? "")))
    .map((session) => {
      const source = sessionSource(session);
      const repo = session.metadata?.origin?.repo ?? undefined;
      const cwd = session.cwd ?? session.metadata?.cwd ?? undefined;
      return {
        id: session.id,
        title: shorten(session.prompt) ?? formatTimestamp(session.timestamp),
        timestamp: session.timestamp,
        detail: [source, repo, cwd].filter(Boolean).join(" · "),
        status: sessionStatus({ ...session, waiting: session.metadata?.waitingForUser === true }),
        device: session.tokenId ?? null,
        prompt: session.prompt ?? undefined,
        cwd,
        source,
        repo,
        ...(session.metadata?.usage ? { usage: session.metadata.usage } : {}),
      };
    });

/**
 * The sessions waiting for their user's answer (`metadata.waitingForUser`,
 * not running or interrupted), as the dashboard's attention items: `{ id,
 * title, url, status: "waiting", updatedAt }`, titled by their first prompt.
 */
const waitingSessions = (sessions = []) => {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  return listItems(sessions)
    .filter((item) => item.status === "waiting")
    .map((item) => {
      const session = byId.get(item.id);
      return {
        id: item.id,
        title: item.title ?? item.id,
        url: `/sessions/${encodeURIComponent(item.id)}`,
        status: "waiting",
        updatedAt: session?.updatedAt ?? session?.timestamp,
      };
    });
};

const ALL_DEVICES = "all";
const UNKNOWN_DEVICE = "unknown";

/**
 * `items` (from `listItems`) from device `deviceId`: a token id from
 * `GET /v1/tokens`, "all" for every session, or "unknown" for those without
 * a device or from one not in `devices`.
 */
const filterByDevice = (items, deviceId = ALL_DEVICES, devices = []) => {
  if (deviceId === ALL_DEVICES) {
    return items;
  }
  if (deviceId === UNKNOWN_DEVICE) {
    const known = new Set(devices.map((device) => device.id));
    return items.filter((item) => item.device === null || !known.has(item.device));
  }
  return items.filter((item) => item.device === deviceId);
};

/**
 * Tabs for a session list filtered by device: "All", then one per device
 * (`GET /v1/tokens`, in its order) that has sessions or isn't revoked, then
 * "Unknown" when some sessions have no listed device. Each is
 * `{ id, label, count, selected }`; `selected` falls back to "all" when it
 * isn't one of them.
 */
const deviceTabs = (items, devices = [], selected = ALL_DEVICES) => {
  const tabs = [{ id: ALL_DEVICES, label: "All", count: items.length }];
  for (const device of devices) {
    const count = filterByDevice(items, device.id).length;
    if (count > 0 || device.revoked_at == null) {
      tabs.push({
        id: device.id,
        label: device.label ?? `Device ${device.device_id}`,
        count,
      });
    }
  }
  const unknown = filterByDevice(items, UNKNOWN_DEVICE, devices).length;
  if (unknown > 0) {
    tabs.push({ id: UNKNOWN_DEVICE, label: "Unknown", count: unknown });
  }
  const current = tabs.some((tab) => tab.id === selected) ? selected : ALL_DEVICES;
  return tabs.map((tab) => ({ ...tab, selected: tab.id === current }));
};

const FILTER_KEYS = ["q", "status", "source", "repo", "device"];

/**
 * The sessions page's filter from its query: `{ q, status, source, repo,
 * device }`, each a string, or undefined when it's missing or empty (and
 * `device` is "all" too).
 */
const sessionFilter = (params) =>
  Object.fromEntries(
    FILTER_KEYS.map((key) => {
      const value = params.get(key)?.trim();
      const empty = value === undefined || value === "";
      return [key, empty || (key === "device" && value === ALL_DEVICES) ? undefined : value];
    })
  );

/**
 * `items` (from `listItems`) that match `filter` (`sessionFilter`): `q` in
 * the prompt, id, working directory or repository (any case), and the exact
 * `status`, `source`, `repo` and `device` (as `filterByDevice`, against
 * `devices`).
 */
const filterSessions = (items, filter = {}, devices = []) => {
  const query = filter.q?.toLowerCase();
  const matches = (item) =>
    (query === undefined ||
      [item.prompt, item.id, item.cwd, item.repo].some((field) =>
        String(field ?? "")
          .toLowerCase()
          .includes(query)
      )) &&
    (filter.status === undefined || item.status === filter.status) &&
    (filter.source === undefined || item.source === filter.source) &&
    (filter.repo === undefined || item.repo === filter.repo);
  return filterByDevice(items.filter(matches), filter.device ?? ALL_DEVICES, devices);
};

/**
 * The values to filter `items` by, with how many sessions have each:
 * `{ status, source, repo }`, each a list of `{ value, count }`, most
 * sessions first.
 */
const sessionFacets = (items) => {
  const facet = (key) => {
    const counts = new Map();
    for (const item of items) {
      if (item[key] !== undefined) {
        counts.set(item[key], (counts.get(item[key]) ?? 0) + 1);
      }
    }
    return [...counts]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value)));
  };
  return { status: facet("status"), source: facet("source"), repo: facet("repo") };
};

/** A session page's title: the session's own, else the page's name. */
const pageTitle = (item) => item?.title ?? "Session";

/**
 * The harness config update in a config form post: the picker fields
 * `model`, `thinking` and `tools` (checkboxes; none checked means none).
 */
const configFromForm = (form) => ({
  model: form.get("model") || undefined,
  thinking: form.get("thinking") || undefined,
  tools: form.getAll("tools").map(String),
});

export {
  waitingSessions,
  configFromForm,
  deviceTabs,
  filterByDevice,
  filterSessions,
  formatTimestamp,
  listItems,
  pageTitle,
  sessionFacets,
  sessionFilter,
  sessionSource,
  UNKNOWN_DEVICE,
};
