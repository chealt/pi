/**
 * The origin tag of sessions synced from here, from an environment object
 * (`process.env` on Bun and Node, the Worker's `env` on Cloudflare), so this
 * module stays runtime-agnostic.
 *
 * @returns {{ runtime: "local" | "github-actions" | "bitbucket-pipelines" | "cloudflare", host?: string, repo?: string, runId?: string }}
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
  // Bitbucket Pipelines sets these in every step; the build number is the
  // run id shown in the pipeline's URL.
  if (env.BITBUCKET_BUILD_NUMBER && env.BITBUCKET_REPO_FULL_NAME) {
    return {
      runtime: "bitbucket-pipelines",
      host,
      repo: env.BITBUCKET_REPO_FULL_NAME,
      runId: env.BITBUCKET_BUILD_NUMBER,
    };
  }
  return { runtime: runtime ?? "local", host };
};

export { detectOrigin };
