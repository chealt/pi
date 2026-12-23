/**
 * The origin tag of sessions synced from here, from an environment object
 * (`process.env` on Bun and Node, the Worker's `env` on Cloudflare), so this
 * module stays runtime-agnostic.
 *
 * @returns {{ runtime: "local" | "github-actions" | "cloudflare", host?: string, repo?: string, runId?: string }}
 */
const detectOrigin = (env = {}, { host, runtime } = {}) => {
  if (runtime === "cloudflare") {
    return { runtime, host };
  }
  if (env.GITHUB_ACTIONS === "true") {
    return {
      runtime: "github-actions",
      host: host ?? env.RUNNER_NAME,
      repo: env.GITHUB_REPOSITORY,
      runId: env.GITHUB_RUN_ID,
    };
  }
  return { runtime: runtime ?? "local", host };
};

export { detectOrigin };
