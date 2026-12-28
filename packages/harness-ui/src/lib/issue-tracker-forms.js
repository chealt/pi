/**
 * The settings page's issue tracker forms: each tracker's fields, and the
 * `PUT /v1/issue-sources/:source` body a posted form makes.
 */

/**
 * @typedef {{ name: string, label: string, placeholder?: string, type?: "text" | "url" | "email", required?: boolean }} TrackerField
 * @typedef {{ source: string, label: string, secret: string, fields: TrackerField[] }} TrackerForm
 */

/**
 * The trackers, each with its config fields (`name` is the config key) and
 * its token's label.
 *
 * @type {readonly TrackerForm[]}
 */
const TRACKER_FORMS = Object.freeze([
  {
    source: "github",
    label: "GitHub",
    secret: "Token (Issues, Pull requests and Checks: Read)",
    fields: [
      {
        name: "repositories",
        label: "Repositories",
        placeholder: "owner/name, owner/other",
        required: true,
      },
    ],
  },
  {
    source: "linear",
    label: "Linear",
    secret: "API key",
    fields: [
      { name: "team", label: "Team key (optional)", placeholder: "ENG" },
      { name: "project", label: "Project (optional)" },
    ],
  },
  {
    source: "jira",
    label: "Jira",
    secret: "API token",
    fields: [
      {
        name: "baseUrl",
        label: "Site URL",
        placeholder: "https://your-site.atlassian.net",
        type: "url",
        required: true,
      },
      { name: "email", label: "Email", type: "email", required: true },
      { name: "project", label: "Project key (optional)", placeholder: "OPS" },
      { name: "jql", label: "JQL (optional)" },
    ],
  },
]);

/**
 * The tracker and `PUT` body of a posted tracker form: its config fields,
 * and its token only when one was typed, so a blank one keeps the saved
 * token. Undefined for an unknown tracker.
 *
 * @param {FormData} form
 * @returns {{ source: string, body: { config: Record<string, string>, secret?: string } } | undefined}
 */
const trackerFromForm = (form) => {
  const value = (name) => String(form.get(name) ?? "").trim();
  const tracker = TRACKER_FORMS.find((entry) => entry.source === value("source"));
  if (tracker === undefined) {
    return undefined;
  }
  const config = Object.fromEntries(tracker.fields.map(({ name }) => [name, value(name)]));
  const secret = value("secret");
  return { source: tracker.source, body: { config, ...(secret === "" ? {} : { secret }) } };
};

/**
 * A tracker's state on the settings page: `app` (the user connected the
 * GitHub App), `lapsed` (they have to again), `saved` (their token), `env` (the
 * server's environment configures it) or `none`.
 *
 * @param {{ source: string, connection?: string, lapsed?: boolean }[] | undefined} saved
 * @param {string} source
 * @param {{ id: string, configured: boolean }[]} environment the sources the environment configures
 */
const trackerState = (saved, source, environment) => {
  const entry = saved?.find((candidate) => candidate.source === source);
  if (entry !== undefined) {
    return entry.connection !== "app" ? "saved" : entry.lapsed ? "lapsed" : "app";
  }
  return environment.some((entry) => entry.id === source && entry.configured) ? "env" : "none";
};

/**
 * What the settings page says after a trip to GitHub, from its query:
 * `{ notice }` for what went wrong, `{ status }` for what went right.
 *
 * @param {URLSearchParams} query
 * @returns {{ notice?: string, status?: string }}
 */
const githubOutcome = (query) => {
  const notices = {
    cancelled: "GitHub wasn't connected: the request was cancelled.",
    expired: "Connecting GitHub took too long. Try again.",
    failed: "GitHub couldn't be connected. Try again.",
  };
  const outcome = query.get("github");
  if (outcome !== null && Object.hasOwn(notices, outcome)) {
    return { notice: notices[outcome] };
  }
  if (query.get("connected") !== "github") {
    return {};
  }
  // GitHub adds it when an organization's owner has to approve the app.
  return query.get("setup_action") === "request"
    ? { status: "Asked the organization's owner to approve GitHub access." }
    : { status: "Connected GitHub." };
};

export { githubOutcome, TRACKER_FORMS, trackerFromForm, trackerState };
