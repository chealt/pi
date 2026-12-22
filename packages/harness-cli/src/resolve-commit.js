import { execFileSync } from "node:child_process";

/**
 * A `resolveCommit(sha)` for `cwd`'s Git repository: the full SHA of the
 * abbreviated one `git commit` printed, or undefined when Git can't resolve
 * it (no repository, unknown or ambiguous SHA). GitHub's commit pages need
 * the full SHA. Results are cached, since artifacts are detected again after
 * every tool call.
 */
const commitResolver = (cwd) => {
  const known = new Map();
  return (sha) => {
    if (!known.has(sha)) {
      let full;
      try {
        full = execFileSync("git", ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`], {
          cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
      } catch {
        full = undefined;
      }
      known.set(sha, full || undefined);
    }
    return known.get(sha);
  };
};

export { commitResolver };
