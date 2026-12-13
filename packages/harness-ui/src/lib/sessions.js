import { sessionStatus } from "@chealt/harness-ui-components";

/** The `SessionList.astro` items for `GET /sessions`, newest first. */
const listItems = (sessions) =>
  [...sessions]
    .sort((a, b) => String(b.timestamp ?? "").localeCompare(String(a.timestamp ?? "")))
    .map((session) => ({ id: session.id, status: sessionStatus(session) }));

/**
 * The harness config update in a config form post: the picker fields
 * `model`, `thinking` and `tools` (checkboxes; none checked means none).
 */
const configFromForm = (form) => ({
  model: form.get("model") || undefined,
  thinking: form.get("thinking") || undefined,
  tools: form.getAll("tools").map(String),
});

export { configFromForm, listItems };
