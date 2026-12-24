/**
 * The home page dashboard's view model: what needs the user's attention, and
 * their issues and pull requests in the order to work on them. Pure and
 * runtime-agnostic; the sources (GitHub, Linear, Jira, Bitbucket, synced
 * sessions) are fetched elsewhere and passed in normalized.
 *
 * A work item extends the shared issue view model (`id`, `source`,
 * `identifier`, `title`, `url`, `stateType`, `updatedAt`) with:
 *
 * - `kind`: `"issue"` or `"pr"`
 * - `assignees`: the source's user ids (GitHub login, Linear id, ...)
 * - `author`: the user id that opened it
 * - `reviewRequestedFrom`: user ids whose review is requested
 * - `inReview`: an issue in its tracker's review state
 * - `draft` (PRs): the PR is a draft
 * - `checks` (PRs): `"failing"`, `"pending"`, `"passing"` or `"none"`
 * - `review` (PRs): `"approved"`, `"changes_requested"`, `"review_required"` or `"none"`
 * - `waitingOnManualStep` (PRs): a workflow or deployment waits for approval
 * - `fromSessions`: found in a session's artifacts rather than a tracker
 * - `sessions`: harness sessions that worked on it, `{ id, status, finished }`
 *
 * `user` maps each source to the user's id in it, e.g.
 * `{ github: "octocat", linear: "u1" }`.
 */

const ISSUE_BUCKETS = [
  { id: "in-progress", label: "In progress", empty: "The harness isn't working on any issue." },
  { id: "review", label: "For your review", empty: "No issues wait for your review." },
  { id: "assigned", label: "Assigned to you", empty: "No other issues are assigned to you." },
  { id: "unassigned", label: "Unassigned", empty: "No open issues without an assignee." },
];

const PR_BUCKETS = [
  { id: "failing", label: "Your PRs with failing checks", empty: "None of your PRs is failing." },
  { id: "open", label: "Your open PRs", empty: "You have no other open PRs." },
  { id: "review", label: "For your review", empty: "No PRs wait for your review." },
  { id: "manual", label: "Waiting for a manual step", empty: "No PRs wait for a manual step." },
];

const ATTENTION_KINDS = [
  { id: "ci", label: "Failing default branch" },
  { id: "pr", label: "Failing pull request" },
  { id: "session", label: "Waiting for your answer" },
];

// States in which an issue or PR is no longer open, across sources.
const CLOSED_STATES = new Set(["closed", "completed", "canceled", "cancelled", "done", "merged"]);

const isOpen = (item) => !CLOSED_STATES.has(String(item?.stateType ?? "").toLowerCase());

const list = (value) => (Array.isArray(value) ? value : []);

const userIn = (user, item) => user?.[item.source];

const isMine = (ids, user, item) => {
  const me = userIn(user, item);
  return me !== undefined && list(ids).includes(me);
};

/** Whether a harness session that worked on `item` hasn't finished it. */
const harnessWorking = (item) => list(item.sessions).some((session) => session?.finished === false);

const issueBucket = (item, user) => {
  if (harnessWorking(item)) {
    return "in-progress";
  }
  const assigned = isMine(item.assignees, user, item);
  if (isMine(item.reviewRequestedFrom, user, item) || (item.inReview === true && assigned)) {
    return "review";
  }
  if (assigned) {
    return "assigned";
  }
  return list(item.assignees).length === 0 ? "unassigned" : undefined;
};

const prBucket = (item, user) => {
  const me = userIn(user, item);
  if ((me !== undefined && item.author === me) || item.fromSessions === true) {
    return item.checks === "failing" ? "failing" : "open";
  }
  if (isMine(item.reviewRequestedFrom, user, item)) {
    return "review";
  }
  return item.waitingOnManualStep === true ? "manual" : undefined;
};

const union = (a, b) => [...new Set([...list(a), ...list(b)])];

const mergeSessions = (a, b) => {
  const byId = new Map();
  for (const session of [...list(a), ...list(b)]) {
    if (session === null || typeof session !== "object") {
      continue;
    }
    const known = byId.get(session.id);
    if (known === undefined) {
      byId.set(session.id, session);
      continue;
    }
    // A session counts as unfinished when any copy says so.
    const finished =
      known.finished === false || session.finished === false
        ? false
        : (session.finished ?? known.finished);
    byId.set(session.id, { ...known, ...session, finished });
  }
  return [...byId.values()];
};

/**
 * One item per `id`: an item found through several queries (e.g. assigned
 * to the user and worked on by the harness) merges into one, keeping the
 * most recently updated fields and the union of its lists.
 */
const dedupe = (items) => {
  const byId = new Map();
  for (const item of list(items)) {
    if (typeof item?.id !== "string") {
      continue;
    }
    const known = byId.get(item.id);
    if (known === undefined) {
      byId.set(item.id, item);
      continue;
    }
    const [older, newer] =
      String(known.updatedAt ?? "") > String(item.updatedAt ?? "") ? [item, known] : [known, item];
    const merged = {
      ...older,
      ...newer,
      assignees: union(older.assignees, newer.assignees),
      reviewRequestedFrom: union(older.reviewRequestedFrom, newer.reviewRequestedFrom),
      sessions: mergeSessions(older.sessions, newer.sessions),
    };
    for (const key of new Set([...Object.keys(older), ...Object.keys(newer)])) {
      if (key === "assignees" || key === "reviewRequestedFrom" || key === "sessions") {
        continue;
      }
      if (Array.isArray(older[key]) || Array.isArray(newer[key])) {
        merged[key] = union(older[key], newer[key]);
      }
    }
    byId.set(item.id, merged);
  }
  return [...byId.values()];
};

/** Most recent activity first; ties by identifier, so the order is stable. */
const byRecency = (a, b) =>
  String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")) ||
  String(a.identifier ?? a.id ?? "").localeCompare(String(b.identifier ?? b.id ?? ""));

const bucketize = (buckets, items) =>
  buckets.map((bucket) => ({
    ...bucket,
    items: items
      .filter((item) => item.bucket === bucket.id)
      .sort(byRecency)
      .map(({ bucket: _bucket, ...item }) => item),
  }));

/**
 * The dashboard's sections from normalized `issues`, `prs`, `sessions`
 * (`{ id, title, url, status, updatedAt }`), failing default-branch `ci`
 * branches (`{ id, repo, branch, url, updatedAt, since }`) and the `user`'s
 * id per source.
 *
 * Returns `{ attention, issues, prs }`: `issues` and `prs` are every bucket
 * in rank order, `{ id, label, empty, items }`, empty ones included, each open item
 * in its highest bucket only; items that fit no bucket are left out.
 * `attention` is a flat list in rank order (failing default branches, the
 * user's failing PRs, sessions waiting for the user), each `{ kind, label,
 * item, since }`: `since` is when the item got into that state (a branch's
 * `since`, a PR's `checksSince`, else its `updatedAt`).
 *
 * @param {{ issues?: any[], prs?: any[], sessions?: any[], ci?: any[], user?: Record<string, any> }} [options]
 */
const dashboard = ({ issues = [], prs = [], sessions = [], ci = [], user = {} } = {}) => {
  const ranked = (items, bucketOf) =>
    dedupe(items)
      .filter(isOpen)
      .map((item) => ({ ...item, bucket: bucketOf(item, user) }))
      .filter((item) => item.bucket !== undefined);
  const issueItems = ranked(issues, issueBucket);
  const prItems = ranked(prs, prBucket);
  const prSections = bucketize(PR_BUCKETS, prItems);
  const label = (kind) => ATTENTION_KINDS.find((entry) => entry.id === kind).label;
  const attention = [
    ...[...list(ci)].sort(byRecency).map((item) => ({ kind: "ci", item })),
    ...prSections[0].items.map((item) => ({ kind: "pr", item })),
    ...list(sessions)
      .filter((session) => session?.status === "waiting")
      .sort(byRecency)
      .map((item) => ({ kind: "session", item })),
  ].map((entry) => ({
    ...entry,
    label: label(entry.kind),
    since: entry.item.since ?? entry.item.checksSince ?? entry.item.updatedAt,
  }));
  return { attention, issues: bucketize(ISSUE_BUCKETS, issueItems), prs: prSections };
};

const UNITS = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

/**
 * How long ago `since` (an ISO date) was, from `now`, in its largest whole
 * unit: "3 days", "1 hour", "less than a minute"; `undefined` without a
 * valid date.
 */
const durationSince = (since, now = Date.now()) => {
  const start = Date.parse(since ?? "");
  if (Number.isNaN(start)) {
    return undefined;
  }
  const elapsed = Math.max(0, now - start);
  const match = UNITS.find(([, size]) => elapsed >= size);
  if (!match) {
    return "less than a minute";
  }
  const count = Math.floor(elapsed / match[1]);
  return `${count} ${match[0]}${count === 1 ? "" : "s"}`;
};

const SHORT_UNITS = [
  ["y", 365 * 86_400_000],
  ["mo", 30 * 86_400_000],
  ["d", 86_400_000],
  ["h", 3_600_000],
  ["m", 60_000],
];

/**
 * How long ago `date` (an ISO date) was, from `now`, for a list's column:
 * "now", "5m", "3h", "2d", "4mo", "1y"; `undefined` without a valid date.
 */
const shortAge = (date, now = Date.now()) => {
  const start = Date.parse(date ?? "");
  if (Number.isNaN(start)) {
    return undefined;
  }
  const elapsed = Math.max(0, now - start);
  const match = SHORT_UNITS.find(([, size]) => elapsed >= size);
  return match ? `${Math.floor(elapsed / match[1])}${match[0]}` : "now";
};

export { ATTENTION_KINDS, dashboard, durationSince, ISSUE_BUCKETS, PR_BUCKETS, shortAge };
