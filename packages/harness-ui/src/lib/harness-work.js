/**
 * What the harness worked on, from the user's synced sessions (`GET
 * /sessions`, whose metadata carries `origin`, `artifacts` and
 * `artifactEvents`): the repositories they ran in or touched, and the issues
 * and pull requests they created, commented on, merged or closed. The
 * dashboard uses it to find the repos the user works in and the issues the
 * harness hasn't finished.
 */

const GITHUB = "github.com";
const BITBUCKET = "bitbucket.org";

// GitHub `/{owner}/{repo}/issues|pull/{n}`, Bitbucket `/pull-requests/{n}`.
const REPO_PAGE =
  /^https:\/\/(github\.com|bitbucket\.org)\/([\w.-]+\/[\w.-]+?)\/(issues|pull|pull-requests)\/(\d+)\b/;
// GitHub `/commit/{sha}`, Bitbucket `/commits/{sha}`.
const COMMIT_PAGE =
  /^https:\/\/(github\.com|bitbucket\.org)\/([\w.-]+\/[\w.-]+?)\/(?:commit|commits)\/[0-9a-f]{7,40}\b/i;
// Jira `/browse/{KEY-n}`, Linear `/issue/{KEY-n}`.
const JIRA_PAGE = /^https:\/\/[^/\s]+\/browse\/([A-Z][A-Z0-9_]+-\d+)\b/;
const LINEAR_PAGE = /^https:\/\/linear\.app\/[^/\s]+\/issue\/([A-Z][A-Z0-9_]+-\d+)\b/;
// The refs harness-core records: `owner/repo#n`, `bitbucket.org/owner/repo#n`
// and Jira keys.
const GITHUB_REF = /^([\w.-]+\/[\w.-]+)#(\d+)$/;
const BITBUCKET_REF = /^bitbucket\.org\/([\w.-]+\/[\w.-]+)#(\d+)$/;
const JIRA_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

// Events after which a session is done with the item.
const DONE_ACTIONS = new Set(["merged", "closed"]);
// Session statuses in which it is still working.
const WORKING = new Set(["running", "interrupted", "waiting"]);

/**
 * The issue or PR an artifact (a URL, or `{ ref, url, title? }`) or artifact
 * event names, as `{ source, kind, identifier, url?, title? }` matching the
 * issue sources' normalized `source` and `identifier`, or undefined.
 */
const workItem = (kind, artifact) => {
  const url = typeof artifact === "string" ? artifact : artifact?.url;
  const ref = typeof artifact === "string" ? undefined : artifact?.ref;
  const title =
    typeof artifact === "object" && typeof artifact?.title === "string" && artifact.title !== ""
      ? artifact.title
      : undefined;
  const page = typeof url === "string" ? url.match(REPO_PAGE) : null;
  if (page) {
    const [, host, repo, , number] = page;
    return {
      source: host === GITHUB ? "github" : "bitbucket",
      kind,
      identifier: `${repo}#${number}`,
      url: page[0],
      ...(title ? { title } : {}),
    };
  }
  const key = (typeof url === "string" && (url.match(JIRA_PAGE) ?? url.match(LINEAR_PAGE))) || null;
  if (key) {
    return {
      source: LINEAR_PAGE.test(url) ? "linear" : "jira",
      kind,
      identifier: key[1],
      url: key[0],
      ...(title ? { title } : {}),
    };
  }
  if (typeof ref !== "string") {
    return undefined;
  }
  const bitbucket = ref.match(BITBUCKET_REF);
  if (bitbucket) {
    return {
      source: "bitbucket",
      kind,
      identifier: `${bitbucket[1]}#${bitbucket[2]}`,
      ...(title ? { title } : {}),
    };
  }
  const github = ref.match(GITHUB_REF);
  if (github) {
    return {
      source: "github",
      kind,
      identifier: `${github[1]}#${github[2]}`,
      ...(title ? { title } : {}),
    };
  }
  return JIRA_KEY.test(ref)
    ? { source: "jira", kind, identifier: ref, ...(title ? { title } : {}) }
    : undefined;
};

/** A listed session's status: `running`, `interrupted`, `waiting` or `idle`. */
const statusOf = (session) => {
  if (session.running) {
    return "running";
  }
  if (session.needsResume) {
    return "interrupted";
  }
  return session.metadata?.waitingForUser === true ? "waiting" : "idle";
};

/** The host of a session's origin repo: Bitbucket for Bitbucket Pipelines. */
const originHost = (origin) => (origin?.runtime === "bitbucket-pipelines" ? BITBUCKET : GITHUB);

const list = (value) => (Array.isArray(value) ? value : []);

/**
 * What the most recent `limit` `sessions` (from `GET /sessions`) worked on:
 *
 * - `repos`: `{ host, repo }` for each session's `origin.repo` and the
 *   repositories of its artifacts, most recently used first;
 * - `items`: `{ source, kind, identifier, url?, title?, updatedAt?, sessions }`,
 *   an issue or PR with every session that recorded it, each `{ id, status,
 *   done }` (`done`: it merged or closed it). `updatedAt` is the latest
 *   session or event time that touched it.
 */
const harnessWork = (sessions, { limit = 500 } = {}) => {
  const recent = [...list(sessions)]
    .sort((a, b) => String(b.timestamp ?? "").localeCompare(String(a.timestamp ?? "")))
    .slice(0, limit);
  const repos = new Map();
  const items = new Map();
  const addRepo = (host, repo) => {
    if (typeof repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(repo)) {
      const key = `${host}/${repo}`;
      if (!repos.has(key)) {
        repos.set(key, { host, repo });
      }
    }
  };
  const addArtifactRepo = (artifact) => {
    if (typeof artifact === "string") {
      const page = artifact.match(COMMIT_PAGE);
      if (page) {
        addRepo(page[1], page[2]);
      }
      return;
    }
    if (typeof artifact?.repo === "string") {
      addRepo(artifact.host ?? GITHUB, artifact.repo);
      return;
    }
    const page = typeof artifact?.url === "string" ? artifact.url.match(COMMIT_PAGE) : null;
    if (page) {
      addRepo(page[1], page[2]);
    }
  };
  for (const session of recent) {
    const metadata = session.metadata ?? {};
    addRepo(originHost(metadata.origin), metadata.origin?.repo);
    for (const artifact of list(metadata.artifacts?.commits)) {
      addArtifactRepo(artifact);
    }
    const status = statusOf(session);
    const touched = [
      ...list(metadata.artifacts?.issues).map((artifact) => ({ kind: "issue", artifact })),
      ...list(metadata.artifacts?.prs).map((artifact) => ({ kind: "pr", artifact })),
      ...list(metadata.artifactEvents)
        .filter((event) => event?.kind === "issue" || event?.kind === "pr")
        .map((event) => ({ kind: event.kind, artifact: event, action: event.action })),
    ];
    for (const { kind, artifact, action } of touched) {
      const item = workItem(kind, artifact);
      if (item === undefined) {
        continue;
      }
      if (item.source === "github" || item.source === "bitbucket") {
        addRepo(item.source === "github" ? GITHUB : BITBUCKET, item.identifier.split("#")[0]);
      }
      const key = `${item.source}:${item.kind}:${item.identifier}`;
      const known = items.get(key) ?? { ...item, sessions: [] };
      if (item.url !== undefined) {
        known.url ??= item.url;
      }
      for (const at of [
        typeof artifact === "object" ? artifact?.timestamp : undefined,
        session.updatedAt,
        session.timestamp,
      ]) {
        if (typeof at === "string" && (known.updatedAt === undefined || at > known.updatedAt)) {
          known.updatedAt = at;
        }
      }
      const entry = known.sessions.find((candidate) => candidate.id === session.id);
      const done = DONE_ACTIONS.has(action);
      if (entry) {
        if (done || action === "reopened") {
          entry.done = done;
        }
      } else {
        known.sessions.push({ id: session.id, status, done });
      }
      items.set(key, known);
    }
  }
  return { repos: [...repos.values()], items: [...items.values()] };
};

const sessionLinks = (sessions) =>
  list(sessions).map(({ id, status, done }) => ({
    id,
    status,
    finished: !WORKING.has(status) && done,
    url: `/sessions/${encodeURIComponent(id)}`,
  }));

/**
 * `issues` (dashboard work items) with the sessions that worked on each, as
 * `dashboard()` reads them: `{ id, status, finished, url }`, `url` being
 * the session's page. A session hasn't
 * finished an open issue while it is running, interrupted or waiting for the
 * user, or until it merged or closed it.
 */
const withSessions = (issues, work) => {
  const byKey = new Map(
    list(work?.items).map((item) => [`${item.source}:${item.kind}:${item.identifier}`, item])
  );
  return issues.map((issue) => {
    const item = byKey.get(`${issue.source}:${issue.kind ?? "issue"}:${issue.identifier}`);
    if (item === undefined) {
      return issue;
    }
    return {
      ...issue,
      sessions: sessionLinks(item.sessions),
    };
  });
};

const SOURCE_LABELS = {
  github: "GitHub",
  bitbucket: "Bitbucket",
  linear: "Linear",
  jira: "Jira",
};

/** The `owner/repo` part of a GitHub/Bitbucket identifier, for display. */
const identifierRepo = (source, identifier) =>
  source === "github" || source === "bitbucket" ? String(identifier).split("#")[0] : undefined;

/**
 * Normalized issues or pull requests recorded by sessions (`work` from
 * `harnessWork`) as the UI's shared view model. Items whose sessions all
 * merged or closed them are closed; the rest are open. Titles are the
 * identifiers when the session didn't record one. Items without a link are
 * left out: a key like `UTF-8` in a command's output looks like Jira's.
 */
const sessionItems = (work, kind) =>
  list(work?.items)
    .filter((item) => item.kind === kind && item.url !== undefined)
    .map((item) => {
      const sessions = sessionLinks(item.sessions);
      const closed = sessions.length > 0 && sessions.every((session) => session.finished);
      const repo = identifierRepo(item.source, item.identifier);
      return {
        id: `${item.source}${kind === "pr" ? ":pr" : ""}:${item.identifier}`,
        kind,
        source: item.source,
        sourceLabel: SOURCE_LABELS[item.source] ?? item.source,
        identifier: item.identifier,
        title: item.title ?? item.identifier,
        ...(item.url ? { url: item.url } : {}),
        state: closed ? "Closed" : "Open",
        stateType: closed ? "closed" : "open",
        assignees: [],
        labels: [],
        ...(kind === "pr" ? { checks: "none", review: "none", fromSessions: true } : {}),
        ...(repo ? { detail: repo } : {}),
        ...(item.updatedAt ? { updatedAt: item.updatedAt } : {}),
        sessions,
      };
    });

/** `items` without any whose source, kind and identifier another item has. */
const uniqueWorkItems = (items, known) => {
  const keys = new Set(
    list(known).map((item) => `${item.source}:${item.kind ?? "issue"}:${item.identifier}`)
  );
  return list(items).filter(
    (item) => !keys.has(`${item.source}:${item.kind ?? "issue"}:${item.identifier}`)
  );
};

/**
 * The items of `kind` recorded by sessions that no source listed, from the
 * sources that could not tell: not configured, failed, or not `asked`.
 * `results` are loadIssueSources' or loadPullRequests'. A source that was
 * asked listed the open items and looked up the recorded ones, so one it did
 * not return is closed, does not exist, or is one the user can't read.
 *
 * @param {any} work
 * @param {"issue" | "pr"} kind
 * @param {any[]} results
 * @param {{ asked?: (source: any) => boolean }} [options]
 */
const unlistedWorkItems = (work, kind, results, { asked = () => true } = {}) => {
  const answered = new Set(
    list(results)
      .filter((result) => result.error === undefined && asked(result.source))
      .map((result) => result.source.id)
  );
  return uniqueWorkItems(
    sessionItems(work, kind),
    list(results).flatMap((result) => (kind === "pr" ? result.prs : result.issues))
  ).filter((item) => !answered.has(item.source));
};

export { harnessWork, sessionItems, uniqueWorkItems, unlistedWorkItems, withSessions, workItem };
