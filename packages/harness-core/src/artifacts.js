/**
 * Detect the commits, issues and pull requests a session produced.
 *
 * Scans the bash tool calls in a session's messages and the output of the
 * ones that create something: `git commit`, `git push`, `gh pr create`,
 * `gh issue create`, `twg bb prs create`, `twg|acli jira workitem create|clone`
 * and, on Bitbucket Cloud, a POST to its pull request or issue API. Jira
 * work items are issues whose `ref` is their key (`PROJ-12`). Remotes and
 * links on github.com and bitbucket.org are recognised, but a GitHub link
 * directly after a quote is ignored. Bitbucket artifacts carry
 * `host: "bitbucket.org"`. Other commands are ignored, so listing or viewing
 * issues doesn't count as producing them.
 */

// Not after a quote: `gh` prints a bare URL, while a quoted one is code or
// data that the same command happened to print.
const GITHUB_URL = /(?<!["'`])https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)\/(pull|issues)\/(\d+)\b/g;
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
// Atlassian's Teamwork Graph CLI opens Bitbucket PRs and prints their
// `links.html.href`.
const TWG_PR_CREATE = /\btwg\s+(?:bitbucket|bb)\s+(?:pull-requests|prs)\s+create\b/;
const isCreate = (command) =>
  /\bgh\s+(?:pr|issue)\s+create\b/.test(command) ||
  TWG_PR_CREATE.test(command) ||
  (BITBUCKET_CREATE.test(command) && /(?:\s-d\b|\s--data|\s--json\b|-X\s*POST\b)/.test(command));

// Jira work items, created with `twg|acli jira workitem create[-bulk]`,
// cloned with `twg|acli jira workitem clone`, or raised as Jira Service
// Management requests with `twg jsm request create`. They print the new
// item's key, with its `<site>/browse/<key>` page or a REST URL
// (`<site>/rest/api/...`) the page's site comes from.
const JIRA_CREATE =
  /\b(?:(?:twg|acli)\s+jira\s+workitem\s+(?:create(?:-bulk)?|clone)|twg\s+jsm\s+request\s+create)\b/;
const JIRA_KEY = /\b[A-Z][A-Z0-9_]+-\d+\b/g;
const JIRA_BROWSE = /https:\/\/([\w.-]+)\/browse\/([A-Z][A-Z0-9_]+-\d+)\b/g;
// OAuth `self` URLs go through api.atlassian.com, which serves no pages.
const JIRA_SELF = /(https:\/\/(?!api\.atlassian\.com\/)[\w.-]+)\/rest\/api\//g;

/**
 * The work items a Jira create command printed, as issues `{ ref: key,
 * url?, host? }`. Keys the command itself names (e.g. `--parent`) aren't new.
 */
const jiraIssuesIn = (command, output) => {
  const named = new Set(command.match(JIRA_KEY) ?? []);
  const pages = new Map(
    [...output.matchAll(JIRA_BROWSE)].map(([url, host, key]) => [key, { url, host }])
  );
  const sites = [...new Set([...output.matchAll(JIRA_SELF)].map(([, site]) => site))];
  const keys = [...new Set(output.match(JIRA_KEY) ?? [])].filter((key) => !named.has(key));
  return keys.map((key) => {
    const page =
      pages.get(key) ??
      (sites.length === 1
        ? { url: `${sites[0]}/browse/${key}`, host: new URL(sites[0]).host }
        : undefined);
    return { type: "issue", ref: key, ...(page && { url: page.url, host: page.host }) };
  });
};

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
    if (JIRA_CREATE.test(command)) {
      produced.push(...jiraIssuesIn(command, output).map((link) => ({ link })));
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

// twg reports failures as "error: ..." or "Failed to ...".
const FAILED = /^\s*(?:error:|Error:|Failed to )/m;

// `twg bb prs merge|decline|comment create`, by `--pull-request <n|url>` or
// (decline) a positional id, in `--repo [workspace/]repo` (with
// `--workspace`) or a local remote.
const TWG_PR_ACTION =
  /\btwg\s+(?:bitbucket|bb)\s+(?:pull-requests|prs)\s+(merge|decline|comment\s+create)\b/;
const TWG_ACTION = { merge: "merged", decline: "closed" };
const flag = (command, names) =>
  command.match(new RegExp(`(?:${names})[\\s=]+["']?([^\\s"']+)`))?.[1];

const twgPrEvents = (command, output) => {
  const action = command.match(TWG_PR_ACTION);
  if (!action || FAILED.test(output)) {
    return [];
  }
  const target =
    flag(command, "--pull-request") ??
    command.slice(action.index + action[0].length).match(/^\s+(?:-\S+\s+\S+\s+)*?(\d+)\b/)?.[1];
  const fromUrl = target?.match(/bitbucket\.org\/([\w.-]+\/[\w.-]+?)\/pull-requests\/(\d+)/);
  const number = fromUrl?.[2] ?? target?.match(/^\d+$/)?.[0];
  if (number === undefined) {
    return [];
  }
  const repoFlag = flag(command, "-r|--repo")?.replace(/^https:\/\/bitbucket\.org\//, "");
  const workspace = flag(command, "-w|--workspace");
  const repo =
    fromUrl?.[1] ??
    (repoFlag?.includes("/") ? repoFlag.replace(/\/$/, "") : undefined) ??
    (repoFlag && workspace ? `${workspace}/${repoFlag}` : undefined) ??
    [...output.matchAll(BITBUCKET_URL)].find(([, , , n]) => n === number)?.[1];
  return [
    {
      kind: "pr",
      action: TWG_ACTION[action[1]] ?? "commented",
      ref: repo ? `${hostRef(BITBUCKET, repo)}#${number}` : `#${number}`,
      ...(repo && { url: webUrl(BITBUCKET, repo, "pr", number), repo, host: BITBUCKET }),
    },
  ];
};

// `twg jira workitem comment create --issue-id KEY` and `acli jira workitem
// comment create --key KEY`.
const JIRA_COMMENT = /\b(?:twg|acli)\s+jira\s+workitem\s+comment\s+create\b/;

const jiraCommentEvents = (command, output) => {
  if (!JIRA_COMMENT.test(command) || FAILED.test(output)) {
    return [];
  }
  const key = flag(command, "--issue-id|-k|--key");
  if (!key || !/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) {
    return [];
  }
  const page = output.match(new RegExp(`https://([\\w.-]+)/browse/${key}\\b[^\\s"')]*`));
  const site = page ? undefined : output.match(JIRA_SELF_ONE)?.[1];
  const url = page?.[0] ?? (site && `${site}/browse/${key}`);
  return [
    {
      kind: "issue",
      action: "commented",
      ref: key,
      ...(url && { url, host: new URL(url).host }),
    },
  ];
};
const JIRA_SELF_ONE = /(https:\/\/(?!api\.atlassian\.com\/)[\w.-]+)\/rest\/api\//;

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
  if (JIRA_CREATE.test(command)) {
    for (const issue of jiraIssuesIn(command, output)) {
      events.push({
        kind: "issue",
        action: "created",
        ref: issue.ref,
        ...(issue.url && { url: issue.url, host: issue.host }),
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
  events.push(...twgPrEvents(command, output), ...jiraCommentEvents(command, output));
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
 *   (`gh pr|issue create|merge|close|reopen|comment`); `created` also from
 *   `twg bb prs create`, `twg|acli jira workitem create|clone`, `twg jsm
 *   request create` and Bitbucket's API; `merged`, `closed` (declined) and
 *   `commented` from `twg bb prs merge|decline|comment create`; `commented`
 *   from `twg|acli jira workitem comment create`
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
