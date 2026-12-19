/**
 * Detect the commits, issues and pull requests a session produced.
 *
 * Scans the bash tool calls in a session's messages and the output of the
 * ones that create something: `git commit`, `git push`, `gh pr create` and
 * `gh issue create`. Other commands are ignored, so listing or viewing
 * issues doesn't count as producing them.
 */

const GITHUB_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)\/(pull|issues)\/(\d+)\b/g;
// `git commit` prints "[branch sha] subject", or "[branch (root-commit) sha]".
const COMMIT_LINE = /^\[([^\]\s]+)(?: \([^)]*\))? ([0-9a-f]{7,40})\]/gm;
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

const commitsIn = (output, repo) =>
  [...output.matchAll(COMMIT_LINE)].map(([, branch, sha]) => ({ sha, branch, repo }));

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
 * a `branch`, and a `repo` and `url` once a `git push` names the remote.
 */
const detectArtifacts = (items) => {
  const commits = [];
  const pushes = [];
  const links = [];
  for (const { command, output } of commandRuns(toMessages(items))) {
    const pushed = /\bgit\b.*\bpush\b/.test(command) ? pushesIn(output) : [];
    pushes.push(...pushed);
    if (/\bgit\b.*\bcommit\b/.test(command)) {
      commits.push(...commitsIn(output, pushed.find((push) => push.repo)?.repo));
    }
    if (/\bgh\s+(?:pr|issue)\s+create\b/.test(command)) {
      links.push(...linksIn(output));
    }
  }

  // A push tells which repository a branch's commits went to.
  const repoOfBranch = new Map();
  for (const push of pushes) {
    if (push.repo) {
      repoOfBranch.set(push.branch, push.repo);
    }
  }

  const artifacts = [];
  const seen = new Set();
  const add = (artifact) => {
    const key = `${artifact.type}:${artifact.ref}`;
    if (!seen.has(key)) {
      seen.add(key);
      artifacts.push(artifact);
    }
  };
  for (const commit of commits) {
    add(commitArtifact({ ...commit, repo: commit.repo ?? repoOfBranch.get(commit.branch) }));
  }
  for (const link of links) {
    add(link);
  }
  return artifacts;
};

export { detectArtifacts };
