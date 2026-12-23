/**
 * Detect the commits, issues and pull requests a session produced.
 *
 * Scans the bash tool calls in a session's messages and the output of the
 * ones that create something: `git commit`, `git push`, `gh pr create`,
 * `gh issue create` and, on Bitbucket Cloud, a POST to its pull request or
 * issue API. Remotes and links on github.com and bitbucket.org are
 * recognised; Bitbucket artifacts carry `host: "bitbucket.org"`. Other commands are ignored, so listing or viewing
 * issues doesn't count as producing them.
 */

const GITHUB_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)\/(pull|issues)\/(\d+)\b/g;
const BITBUCKET_URL =
  /https:\/\/bitbucket\.org\/([\w.-]+\/[\w.-]+?)\/(pull-requests|issues)\/(\d+)\b/g;
const GITHUB = "github.com";
const BITBUCKET = "bitbucket.org";
// The web paths of each supported host.
const PATHS = {
  [GITHUB]: { pr: "pull", issue: "issues", commit: "commit", branch: "tree" },
  [BITBUCKET]: { pr: "pull-requests", issue: "issues", commit: "commits", branch: "branch" },
};
/** The web page of `id` (a number, SHA or branch) of `kind` in `host`'s `repo`. */
const webUrl = (host, repo, kind, id) => `https://${host}/${repo}/${PATHS[host][kind]}/${id}`;
// GitHub refs stay `owner/repo#n`; other hosts' carry the host, so the same
// `owner/repo` on two hosts doesn't collide.
const hostRef = (host, repo) => (host === GITHUB ? repo : `${host}/${repo}`);
// `git commit` prints "[branch sha] subject", "[branch (root-commit) sha]" or,
// on a detached HEAD, "[detached HEAD sha] subject".
const COMMIT_LINE = /^\[(?:([^\]\s]+)(?: \([^)]*\))?|detached HEAD) ([0-9a-f]{7,40})\]/gm;
// `git rebase` prints "Successfully rebased and updated refs/heads/<branch>."
const REBASED = /Successfully rebased and updated refs\/heads\/(\S+?)\.?$/gm;
// `git push` prints "To <remote>" then a line per updated ref.
// The remote is https (optionally with a user), scp-like ssh or ssh://.
const PUSH_REMOTE =
  /^To (?:https:\/\/(?:[^@/\s]+@)?(github\.com|bitbucket\.org)\/|(?:git@)?(github\.com|bitbucket\.org):|ssh:\/\/git@(github\.com|bitbucket\.org)\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/m;
const PUSH_REF =
  /^\s*[+*-]?\s*(?:[0-9a-f]{7,40}\.{2,3}[0-9a-f]{7,40}|\[new branch\])\s+\S+\s+->\s+(\S+)/gm;

const textOf = (content) => {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
};

/** Session messages or entries as `{ message, timestamp }`. */
const toMessages = (items) =>
  items.map((item) =>
    item.type === "message" && item.message
      ? { message: item.message, timestamp: item.timestamp ?? item.message.timestamp }
      : { message: item, timestamp: item.timestamp }
  );

const isoTime = (timestamp) => {
  if (timestamp === undefined || timestamp === null) {
    return undefined;
  }
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

const commandRuns = (messages) => {
  const commands = new Map();
  const runs = [];
  for (const { message, timestamp } of messages) {
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type === "toolCall" && part.name === "bash") {
          commands.set(part.id, String(part.arguments?.command ?? ""));
        }
      }
    } else if (message.role === "toolResult" && commands.has(message.toolCallId)) {
      runs.push({
        command: commands.get(message.toolCallId),
        output: textOf(message.content),
        toolCallId: message.toolCallId,
        timestamp: isoTime(timestamp),
      });
    }
  }
  return runs;
};

const commitsIn = (output) =>
  [...output.matchAll(COMMIT_LINE)].map(([, branch, sha]) => ({ sha, branch }));

const pushesIn = (output) => {
  const remote = output.match(PUSH_REMOTE);
  const repo = remote?.[4];
  const host = remote && (remote[1] ?? remote[2] ?? remote[3]);
  return [...output.matchAll(PUSH_REF)].map((match) => {
    const line = output.slice(match.index).split("\n")[0];
    // A forced update starts with "+" and ends with "(forced update)".
    return {
      branch: match[1],
      repo,
      host,
      forced: /^\s*\+/.test(line) || line.endsWith("(forced update)"),
    };
  });
};

const linksIn = (output) => [
  ...[...output.matchAll(GITHUB_URL)].map(([url, repo, kind, number]) => ({
    type: kind === "pull" ? "pr" : "issue",
    ref: `${repo}#${number}`,
    url,
  })),
  ...[...output.matchAll(BITBUCKET_URL)].map(([url, repo, kind, number]) => ({
    type: kind === "pull-requests" ? "pr" : "issue",
    ref: `${hostRef(BITBUCKET, repo)}#${number}`,
    url,
    repo,
    host: BITBUCKET,
  })),
];

// Bitbucket has no `gh`: PRs and issues are created by POSTing to its API
// (`.../repositories/<owner>/<repo>/pullrequests` or `/issues`), which
// answers with the new one's `links.html.href`.
const BITBUCKET_CREATE =
  /\bapi\.bitbucket\.org\/2\.0\/repositories\/[\w.-]+\/[\w.-]+\/(?:pullrequests|issues)\/?(?=["'\s]|$)/;
const isCreate = (command) =>
  /\bgh\s+(?:pr|issue)\s+create\b/.test(command) ||
  (BITBUCKET_CREATE.test(command) && /(?:\s-d\b|\s--data|\s--json\b|-X\s*POST\b)/.test(command));

// GitHub only serves commit pages by full SHA, and `git commit` prints an
// abbreviated one, so a link needs the SHA resolved first.
const FULL_SHA = /^[0-9a-f]{40}$/;

const commitArtifact = ({ sha, branch, repo, host = GITHUB }, resolveCommit) => {
  const full = repo ? (resolveCommit?.(sha) ?? sha) : undefined;
  return {
    type: "commit",
    ref: sha,
    ...(branch && { branch }),
    ...(repo &&
      FULL_SHA.test(full ?? "") &&
      full.startsWith(sha) && {
        repo,
        ...(host !== GITHUB && { host }),
        url: webUrl(host, repo, "commit", full),
      }),
  };
};

/**
 * Artifacts produced by the bash tool calls in `items`: session messages or
 * session entries. `resolveCommit(sha)` turns the abbreviated SHA `git
 * commit` printed into the full one (e.g. with `git rev-parse`), since
 * GitHub's commit pages need it; without it, or when it can't, a commit gets
 * no `url`. Returns a deduplicated list, in the order they were
 * produced, of `{ type: "commit" | "issue" | "pr", ref, url }`. Commits have
 * a `branch`, and a `repo` and `url` once a `git push` in the same command
 * or a later one names the GitHub or Bitbucket remote for that branch
 * (Bitbucket ones also get `host: "bitbucket.org"`).
 */
const detectArtifacts = (items, { resolveCommit } = {}) => {
  const produced = [];
  const pushes = [];
  const rewrites = [];
  const runs = commandRuns(toMessages(items));
  for (const [run, { command, output }] of runs.entries()) {
    if (/\bgit\b[\s\S]*\bpush\b/.test(command)) {
      pushes.push(...pushesIn(output).map((push) => ({ ...push, run })));
    }
    if (/\bgit\b[\s\S]*\bcommit\b/.test(command)) {
      const commits = commitsIn(output);
      produced.push(...commits.map((commit) => ({ commit, run })));
      if (/\s--amend\b/.test(command)) {
        rewrites.push(...commits.map(({ branch }) => ({ branch, run })));
      }
    }
    if (/\bgit\b[\s\S]*\brebase\b/.test(command)) {
      rewrites.push(...[...output.matchAll(REBASED)].map(([, branch]) => ({ branch, run })));
    }
    if (isCreate(command)) {
      produced.push(...linksIn(output).map((link) => ({ link })));
    }
  }

  // A push tells which repository a branch's commits went to, as long as the
  // push is in the same command as the commit or a later one, and the branch
  // wasn't rewritten (amended or rebased) in between: a commit replaced
  // before it was pushed never reaches GitHub, so its link would 404.
  const repoOf = (commit, run) => {
    const push = pushes.find(
      (candidate) => candidate.run >= run && candidate.repo && candidate.branch === commit.branch
    );
    const rewritten = rewrites.some(
      (rewrite) =>
        rewrite.branch === commit.branch &&
        rewrite.run > run &&
        (push === undefined || rewrite.run <= push.run)
    );
    return rewritten ? undefined : push;
  };

  const artifacts = [];
  const seen = new Set();
  const add = (artifact) => {
    const key = `${artifact.type}:${artifact.ref}`;
    if (!seen.has(key)) {
      seen.add(key);
      artifacts.push(artifact);
    }
  };
  for (const { commit, link, run } of produced) {
    if (commit) {
      const push = repoOf(commit, run);
      add(commitArtifact({ ...commit, repo: push?.repo, host: push?.host }, resolveCommit));
    } else {
      add(link);
    }
  }
  return artifacts;
};

// `gh pr merge` / `gh pr close` / `gh issue close` print e.g.
// "✓ Squashed and merged pull request chealt/pi#42 (title)" or
// "✓ Closed issue #7 (title)".
const GH_DONE =
  /\b(merged|Merged|Closed|closed|Reopened|reopened) (pull request|issue) (?:([\w.-]+\/[\w.-]+?))?#(\d+)/g;
const GH_STATE_COMMAND = /\bgh\s+(pr|issue)\s+(merge|close|reopen)\b/;
const GH_COMMENT_COMMAND = /\bgh\s+(pr|issue)\s+comment\b/;

const repoOfUrl = (url) => url?.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)\//)?.[1];

/** The `owner/repo#n` a `gh pr|issue <verb> <n|url>` command names, if any. */
const commandTarget = (command) => {
  const url = command.match(GITHUB_URL_ONE);
  if (url) {
    return { repo: url[1], number: url[3] };
  }
  const repo = command.match(/(?:-R|--repo)[\s=]+([\w.-]+\/[\w.-]+)/)?.[1];
  const number = command.match(/\bgh\s+(?:pr|issue)\s+\w+\s+#?(\d+)\b/)?.[1];
  return number === undefined ? undefined : { repo, number };
};
const GITHUB_URL_ONE = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)\/(pull|issues)\/(\d+)\b/;

const ACTION = {
  merged: "merged",
  closed: "closed",
  reopened: "reopened",
  merge: "merged",
  close: "closed",
  reopen: "reopened",
};

const refOf = (repo, number) => (repo ? `${repo}#${number}` : `#${number}`);
const urlOf = (kind, repo, number) => (repo ? webUrl(GITHUB, repo, kind, number) : undefined);

/** The events one `{ command, output }` run produced, without its tool call. */
const runEvents = ({ command, output }) => {
  const events = [];
  if (/\bgit\b[\s\S]*\bcommit\b/.test(command)) {
    for (const { sha, branch } of commitsIn(output)) {
      events.push({ kind: "commit", action: "created", ref: sha, ...(branch && { branch }) });
    }
  }
  if (/\bgit\b[\s\S]*\brebase\b/.test(command)) {
    for (const [, branch] of output.matchAll(REBASED)) {
      events.push({ kind: "branch", action: "rebased", ref: branch });
    }
  }
  if (/\bgit\b[\s\S]*\bpush\b/.test(command)) {
    for (const { branch, repo, host, forced } of pushesIn(output)) {
      events.push({
        kind: "branch",
        action: forced ? "force-pushed" : "pushed",
        ref: branch,
        ...(repo && {
          repo,
          ...(host !== GITHUB && { host }),
          url: webUrl(host, repo, "branch", branch),
        }),
      });
    }
  }
  if (isCreate(command)) {
    for (const link of linksIn(output)) {
      events.push({
        kind: link.type,
        action: "created",
        ref: link.ref,
        url: link.url,
        repo: link.repo ?? repoOfUrl(link.url),
        ...(link.host && { host: link.host }),
      });
    }
  }
  const state = command.match(GH_STATE_COMMAND);
  if (state) {
    const kind = state[1];
    const done = [...output.matchAll(GH_DONE)].filter(
      ([, , noun]) => (noun === "issue") === (kind === "issue")
    );
    const target = commandTarget(command);
    for (const [, verb, , repo, number] of done) {
      const resolved = repo ?? target?.repo;
      events.push({
        kind,
        action: ACTION[verb.toLowerCase()],
        ref: refOf(resolved, number),
        ...(urlOf(kind, resolved, number) && { url: urlOf(kind, resolved, number) }),
        ...(resolved && { repo: resolved }),
      });
    }
  }
  const comment = command.match(GH_COMMENT_COMMAND);
  if (comment) {
    for (const [url, repo, , number] of output.matchAll(GITHUB_URL)) {
      events.push({
        kind: comment[1],
        action: "commented",
        ref: `${repo}#${number}`,
        // With its `#issuecomment-…` anchor, when gh printed one.
        url: output.slice(output.indexOf(url)).match(/^[^\s)]+/)[0],
        repo,
      });
    }
  }
  return events;
};

/**
 * What the bash tool calls in `items` (session messages or entries) did to
 * commits, branches, issues and pull requests, in order: one event per
 * action, tied to its tool call and the time of its result.
 *
 * - commits: `created` (`git commit`)
 * - branches: `pushed`, `force-pushed` (`git push`), `rebased` (`git rebase`)
 * - issues and PRs: `created`, `merged`, `closed`, `reopened`, `commented`
 *   (`gh pr|issue create|merge|close|reopen|comment`)
 *
 * @returns {import("@chealt/harness-store").ArtifactEvent[]}
 */
const detectArtifactEvents = (items) => {
  const events = [];
  const seen = new Set();
  for (const run of commandRuns(toMessages(items))) {
    for (const event of runEvents(run)) {
      const full = {
        ...event,
        toolCallId: run.toolCallId,
        ...(run.timestamp && { timestamp: run.timestamp }),
      };
      const key = `${full.toolCallId}:${full.kind}:${full.action}:${full.ref}`;
      if (!seen.has(key)) {
        seen.add(key);
        events.push(full);
      }
    }
  }
  return events;
};

export { detectArtifactEvents, detectArtifacts };
