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
    }));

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

export { configFromForm, formatTimestamp, listItems, pageTitle };
