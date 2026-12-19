/**
 * Detect the commits, issues and pull requests a session produced.
 *
 * Scans the bash tool calls in a session's messages and the output of the
 * ones that create something: `git commit`, `git push`, `gh pr create` and
 * `gh issue create`. Other commands are ignored, so listing or viewing
 * issues doesn't count as producing them.
 */

const GITHUB_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)\/(pull|issues)\/(\d+)\b/g;
// `git commit` prints "[branch sha] subject", "[branch (root-commit) sha]" or,
// on a detached HEAD, "[detached HEAD sha] subject".
const COMMIT_LINE = /^\[(?:([^\]\s]+)(?: \([^)]*\))?|detached HEAD) ([0-9a-f]{7,40})\]/gm;
// `git push` prints "To <remote>" then a line per updated ref.
const PUSH_REMOTE =
  /^To (?:https:\/\/github\.com\/|(?:git@)?github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/m;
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

const toMessages = (items) =>
  items.map((item) => (item.type === "message" && item.message ? item.message : item));

const commandRuns = (messages) => {
  const commands = new Map();
  const runs = [];
  for (const message of messages) {
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type === "toolCall" && part.name === "bash") {
          commands.set(part.id, String(part.arguments?.command ?? ""));
        }
      }
    } else if (message.role === "toolResult" && commands.has(message.toolCallId)) {
      runs.push({ command: commands.get(message.toolCallId), output: textOf(message.content) });
    }
  }
  return runs;
};

const commitsIn = (output) =>
  [...output.matchAll(COMMIT_LINE)].map(([, branch, sha]) => ({ sha, branch }));

const pushesIn = (output) => {
  const repo = output.match(PUSH_REMOTE)?.[1];
  return [...output.matchAll(PUSH_REF)].map(([, branch]) => ({ branch, repo }));
};

const linksIn = (output) =>
  [...output.matchAll(GITHUB_URL)].map(([url, repo, kind, number]) => ({
    type: kind === "pull" ? "pr" : "issue",
    ref: `${repo}#${number}`,
    url,
  }));

const commitArtifact = ({ sha, branch, repo }) => ({
  type: "commit",
  ref: sha,
  ...(branch && { branch }),
  ...(repo && { repo, url: `https://github.com/${repo}/commit/${sha}` }),
});

/**
 * Artifacts produced by the bash tool calls in `items`: session messages or
 * session entries. Returns a deduplicated list, in the order they were
 * produced, of `{ type: "commit" | "issue" | "pr", ref, url }`. Commits have
 * a `branch`, and a `repo` and `url` once a `git push` in the same command
 * or a later one names the GitHub remote for that branch.
 */
const detectArtifacts = (items) => {
  const produced = [];
  const pushes = [];
  const runs = commandRuns(toMessages(items));
  for (const [run, { command, output }] of runs.entries()) {
    if (/\bgit\b[\s\S]*\bpush\b/.test(command)) {
      pushes.push(...pushesIn(output).map((push) => ({ ...push, run })));
    }
    if (/\bgit\b[\s\S]*\bcommit\b/.test(command)) {
      produced.push(...commitsIn(output).map((commit) => ({ commit, run })));
    }
    if (/\bgh\s+(?:pr|issue)\s+create\b/.test(command)) {
      produced.push(...linksIn(output).map((link) => ({ link })));
    }
  }

  // A push tells which repository a branch's commits went to, as long as the
  // push is in the same command as the commit or a later one.
  const repoOf = (commit, run) =>
    pushes.find((push) => push.run >= run && push.repo && push.branch === commit.branch)?.repo;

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
      add(commitArtifact({ ...commit, repo: repoOf(commit, run) }));
    } else {
      add(link);
    }
  }
  return artifacts;
};

export { detectArtifacts };
