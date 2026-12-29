import { formatTimestamp } from "./sessions.js";

/**
 * How the Runners page presents harness-cloud's `GET /v1/runners`: each
 * continuation target's kind, where it runs, and whether it can run now.
 */

/** Each runner kind's name on the page. */
const RUNNER_KIND_LABELS = Object.freeze({
  device: "Device",
  github: "GitHub Actions",
  bitbucket: "Bitbucket Pipelines",
  cloudflare: "Cloudflare Worker",
});

/** The session page's prompt form, which the Continue buttons post. */
const PROMPT_FORM_ID = "session-prompt";

/** What to know before continuing on a kind of runner. */
const RUNNER_KIND_NOTES = Object.freeze({
  cloudflare: "No file system, shell or git",
});

/** The `Status.astro` labels: an available runner is `done`, a disabled one `interrupted`. */
const RUNNER_STATUS_LABELS = Object.freeze({ done: "Available", interrupted: "Disabled" });

/**
 * A runner's `Status.astro` status.
 *
 * @param {{ available: boolean }} runner
 * @returns {"done" | "interrupted"}
 */
const runnerStatus = (runner) => (runner.available ? "done" : "interrupted");

/**
 * Where a runner runs, from its kind and config: a device's host, a
 * repository's workflow or pipeline, or a Worker's host. Undefined when the
 * config doesn't say.
 *
 * @param {{ kind: string, config?: Record<string, string>, host?: string }} runner
 * @returns {string | undefined}
 */
const runnerTarget = ({ kind, config = {}, host }) => {
  const at = (where, ref) => (ref === undefined ? where : `${where} on ${ref}`);
  if (kind === "device") {
    return host;
  }
  if (kind === "github" && config.repository !== undefined && config.workflow !== undefined) {
    return at(`${config.repository} · ${config.workflow}`, config.ref);
  }
  if (
    kind === "bitbucket" &&
    config.workspace !== undefined &&
    config.repository !== undefined &&
    config.pipeline !== undefined
  ) {
    return at(`${config.workspace}/${config.repository} · ${config.pipeline}`, config.ref);
  }
  if (kind === "cloudflare" && config.url !== undefined) {
    try {
      return new URL(config.url).host;
    } catch {
      return config.url;
    }
  }
  return undefined;
};

/**
 * A runner's presence for the page: when a device's daemon last reported,
 * if it has, else undefined.
 *
 * @param {{ lastSeenAt?: string }} runner
 * @returns {string | undefined}
 */
const runnerPresence = (runner) => {
  const seen = formatTimestamp(runner.lastSeenAt);
  return seen === undefined ? undefined : `Last seen ${seen}`;
};

/**
 * What the page says of a runner's provider token: its last characters and
 * when it expires, or undefined when harness-cloud knows neither.
 *
 * @param {{ connection?: string, secretHint?: string, secretExpiresAt?: string }} runner
 * @returns {string | undefined}
 */
const runnerToken = ({ connection, secretHint, secretExpiresAt }) => {
  if (connection === "app") {
    return "Uses your GitHub connection";
  }
  const expires = formatTimestamp(secretExpiresAt);
  const parts = [
    ...(secretHint === undefined ? [] : [`Access token ending in ${secretHint}`]),
    ...(expires === undefined ? [] : [`expires ${expires}`]),
  ];
  return parts.length === 0
    ? undefined
    : parts.join(", ").replace(/^expires/, "Access token expires");
};

/**
 * The runners in the page's order: by kind (devices first, as listed in
 * `RUNNER_KIND_LABELS`), then by label.
 *
 * @template {{ kind: string, label: string }} T
 * @param {T[]} runners
 * @returns {T[]}
 */
const sortRunners = (runners) => {
  const kinds = Object.keys(RUNNER_KIND_LABELS);
  const rank = (kind) => (kinds.includes(kind) ? kinds.indexOf(kind) : kinds.length);
  return runners.toSorted(
    (a, b) => rank(a.kind) - rank(b.kind) || a.label.localeCompare(b.label, "en")
  );
};

/**
 * The runners by kind, in the page's order, for the picker: `[{ kind,
 * label, runners }]`, only the kinds there are.
 *
 * @template {{ kind: string, label: string }} T
 * @param {T[]} runners
 * @returns {{ kind: string, label: string, runners: T[] }[]}
 */
const groupRunners = (runners) =>
  [...Map.groupBy(sortRunners(runners), ({ kind }) => kind)].map(([kind, members]) => ({
    kind,
    label: RUNNER_KIND_LABELS[kind] ?? kind,
    runners: members,
  }));

/**
 * What continuing the session leaves behind, from the runners' `warning`
 * (harness-cloud's `GET /v1/runners?sessionId=`): one sentence, since it is
 * the same for each runner that has it. An estimate says it is one.
 *
 * @param {{ warning?: { source: string, message: string } }[]} runners
 * @returns {string | undefined}
 */
const continueWarning = (runners) => {
  const warning = runners.find((runner) => runner.warning !== undefined)?.warning;
  if (warning === undefined) {
    return undefined;
  }
  return warning.source === "transcript" ? `Estimated: ${warning.message}` : warning.message;
};

/** Each kind's config fields in the page's forms. */
const CONFIG_FIELDS = Object.freeze({
  github: ["repository", "workflow", "ref"],
  bitbucket: ["workspace", "repository", "pipeline", "ref"],
  cloudflare: ["url"],
});

/**
 * A `POST /v1/runners` body from one of the page's add forms: its kind,
 * name, the kind's config fields (blank ones left out) and its token, or
 * `connection: "app"` for the user's GitHub connection, with `setup: true`
 * to let harness-cloud set up the repository.
 *
 * @param {FormData} form
 * @returns {{ kind: string, label: string, config: Record<string, string>, secret?: string, connection?: "app", setup?: true }}
 */
const runnerFromForm = (form) => {
  const value = (name) => String(form.get(name) ?? "").trim();
  const kind = value("kind");
  const fields = Object.hasOwn(CONFIG_FIELDS, kind) ? CONFIG_FIELDS[kind] : [];
  const config = Object.fromEntries(
    fields.map((name) => [name, value(name)]).filter(([, field]) => field !== "")
  );
  const access =
    value("connection") === "app" && value("secret") === ""
      ? { connection: "app", ...(value("setup") === "" ? {} : { setup: true }) }
      : { secret: value("secret") };
  return { kind, label: value("label"), config, ...access };
};

/**
 * The runner a session came from, to continue it there: the device runner
 * of the device token that pushed it (`tokenId`), or for a session from CI
 * the GitHub or Bitbucket runner of its repository, or for one from a
 * Cloudflare Worker the first Cloudflare runner. Undefined when none
 * matches, as for a local harness's sessions.
 *
 * @template {{ kind: string, config?: Record<string, string> }} T
 * @param {T[]} runners
 * @param {{ origin?: { runtime?: string, repo?: string }, tokenId?: string | null }} session
 * @returns {T | undefined}
 */
const originRunner = (runners, { origin, tokenId } = {}) => {
  const runtime = origin?.runtime;
  const repo = origin?.repo;
  return runners.find(({ kind, config = {} }) => {
    if (runtime === "github-actions") {
      return kind === "github" && repo !== undefined && config.repository === repo;
    }
    if (runtime === "bitbucket-pipelines") {
      return (
        kind === "bitbucket" &&
        repo !== undefined &&
        `${config.workspace}/${config.repository}` === repo
      );
    }
    if (runtime === "cloudflare") {
      return kind === "cloudflare";
    }
    return kind === "device" && typeof tokenId === "string" && config.tokenId === tokenId;
  });
};

/** Jobs that hold or wait for the session's lease (harness-cloud's OPEN_STATES). */
const OPEN_JOB_STATES = Object.freeze(["queued", "dispatched", "claimed", "running"]);

/**
 * The session's continuation from its jobs (`GET /v1/jobs?sessionId=`,
 * newest first): whether one is open, so the session can't continue
 * elsewhere until it ends, and a sentence about the latest one. Undefined
 * without jobs.
 *
 * @param {{ runnerId: string, state: string, error?: string }[]} jobs
 * @param {{ id: string, label: string }[]} runners
 * @returns {{ open: boolean, text: string } | undefined}
 */
const continuation = (jobs, runners) => {
  const [job] = jobs;
  if (job === undefined) {
    return undefined;
  }
  const label = runners.find((runner) => runner.id === job.runnerId)?.label ?? "a removed runner";
  if (OPEN_JOB_STATES.includes(job.state)) {
    return { open: true, text: `Continuing on ${label}: ${job.state}.` };
  }
  const error = job.error === undefined ? "" : ` (${job.error})`;
  return { open: false, text: `Last continued on ${label}: ${job.state}${error}.` };
};

export {
  PROMPT_FORM_ID,
  RUNNER_KIND_LABELS,
  RUNNER_KIND_NOTES,
  RUNNER_STATUS_LABELS,
  continuation,
  continueWarning,
  groupRunners,
  originRunner,
  runnerFromForm,
  runnerPresence,
  runnerStatus,
  runnerTarget,
  runnerToken,
  sortRunners,
};
