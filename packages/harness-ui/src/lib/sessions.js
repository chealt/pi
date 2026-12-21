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

/** The `SessionList.astro` items for `GET /sessions`, newest first. */
const listItems = (sessions) =>
  [...sessions]
    .sort((a, b) => String(b.timestamp ?? "").localeCompare(String(a.timestamp ?? "")))
    .map((session) => ({
      id: session.id,
      title: formatTimestamp(session.timestamp),
      subtitle: shorten(session.prompt),
      status: sessionStatus(session),
      device: session.tokenId ?? null,
    }));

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

/** A session page's title: the page name, then the session's subtitle. */
const pageTitle = (item) =>
  item?.subtitle === undefined ? "Session" : `Session - ${item.subtitle}`;

/**
 * The harness config update in a config form post: the picker fields
 * `model`, `thinking` and `tools` (checkboxes; none checked means none).
 */
const configFromForm = (form) => ({
  model: form.get("model") || undefined,
  thinking: form.get("thinking") || undefined,
  tools: form.getAll("tools").map(String),
});

export { configFromForm, deviceTabs, filterByDevice, formatTimestamp, listItems, pageTitle };
