/**
 * The on-demand runners (README: Runners and jobs): a GitHub Actions
 * `workflow_dispatch` workflow and a Bitbucket Pipelines custom pipeline,
 * both running `chealt-harness continue --job <id>`, and a self-hosted
 * harness-store-do Worker that continues the session in a Durable Object. For each kind,
 * `verify({ config, secret })` checks the provider token before the runner
 * is saved, answering `{ expiresAt }` (ms) when the provider says when the
 * token expires, `dispatch({ job, runner, secret })` starts the workflow or
 * pipeline with the job's id, and `health({ config, secret })` answers why
 * the runner can't take a job now, or undefined. Verify and dispatch throw
 * an `Error` the provider's answer explains.
 */

const GITHUB_API = "https://api.github.com";
const BITBUCKET_API = "https://api.bitbucket.org/2.0";

/** When the token of a GitHub request expires, e.g. `2026-12-31 00:00:00 UTC`. */
const GITHUB_EXPIRY_HEADER = "github-authentication-token-expiration";

/** The input and variable that carry the job id to the workflow or pipeline. */
const GITHUB_JOB_INPUT = "job_id";
const BITBUCKET_JOB_VARIABLE = "CHEALT_JOB_ID";

const providerError = async (provider, response, what) => {
  let detail = "";
  try {
    const body = await response.json();
    detail =
      body?.message ?? (typeof body?.error === "string" ? body.error : body?.error?.message) ?? "";
  } catch {
    detail = "";
  }
  const reason =
    response.status === 401
      ? "the token is invalid or expired"
      : response.status === 403
        ? "the token lacks the permission"
        : response.status === 404
          ? "not found, or the token can't see it"
          : `HTTP ${response.status}`;
  // `refused`: the token itself no longer works, whatever it is used for.
  return Object.assign(
    new Error(`${provider} ${what}: ${reason}${detail === "" ? "" : ` (${detail})`}`),
    { refused: response.status === 401 }
  );
};

const createGithubProvider = ({ fetch }) => {
  const call = (secret, path, init = {}) =>
    fetch(`${GITHUB_API}${path}`, {
      ...init,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${secret}`,
        "user-agent": "chealt-harness-cloud",
        "x-github-api-version": "2022-11-28",
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
    });
  const workflowPath = ({ repository, workflow }) =>
    `/repos/${repository}/actions/workflows/${encodeURIComponent(workflow)}`;

  const defaultBranch = async ({ repository }, secret) => {
    const response = await call(secret, `/repos/${repository}`);
    if (!response.ok) {
      throw await providerError("GitHub", response, `repository ${repository}`);
    }
    return (await response.json()).default_branch;
  };

  return {
    verify: async ({ config, secret }) => {
      const response = await call(secret, workflowPath(config));
      if (!response.ok) {
        throw await providerError("GitHub", response, `workflow ${config.workflow}`);
      }
      const expiresAt = Date.parse(response.headers.get(GITHUB_EXPIRY_HEADER) ?? "");
      return Number.isNaN(expiresAt) ? undefined : { expiresAt };
    },
    dispatch: async ({ job, runner, secret }) => {
      const { config } = runner;
      const ref = config.ref ?? (await defaultBranch(config, secret));
      const response = await call(secret, `${workflowPath(config)}/dispatches`, {
        method: "POST",
        body: JSON.stringify({ ref, inputs: { [GITHUB_JOB_INPUT]: job.id } }),
      });
      if (!response.ok) {
        throw await providerError("GitHub", response, `dispatch of ${config.workflow}`);
      }
    },
  };
};

const createBitbucketProvider = ({ fetch }) => {
  const call = (secret, path, init = {}) =>
    fetch(`${BITBUCKET_API}${path}`, {
      ...init,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${secret}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
    });
  const repositoryPath = ({ workspace, repository }) =>
    `/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repository)}`;

  const readRepository = async (config, secret) => {
    const response = await call(secret, repositoryPath(config));
    if (!response.ok) {
      throw await providerError(
        "Bitbucket",
        response,
        `repository ${config.workspace}/${config.repository}`
      );
    }
    return response.json();
  };

  return {
    verify: async ({ config, secret }) => {
      await readRepository(config, secret);
    },
    dispatch: async ({ job, runner, secret }) => {
      const { config } = runner;
      const ref = config.ref ?? (await readRepository(config, secret)).mainbranch?.name;
      if (typeof ref !== "string" || ref === "") {
        throw new Error("Bitbucket repository has no main branch; set the runner's ref");
      }
      const response = await call(secret, `${repositoryPath(config)}/pipelines/`, {
        method: "POST",
        body: JSON.stringify({
          target: {
            type: "pipeline_ref_target",
            ref_type: "branch",
            ref_name: ref,
            selector: { type: "custom", pattern: config.pipeline },
          },
          variables: [{ key: BITBUCKET_JOB_VARIABLE, value: job.id }],
        }),
      });
      if (!response.ok) {
        throw await providerError("Bitbucket", response, `pipeline ${config.pipeline}`);
      }
    },
  };
};

/** A health check holds up listing the runners, so it doesn't wait for long. */
const HEALTH_TIMEOUT_MS = 3000;

/** The path of a runner Worker's API, under its registered URL. */
const CLOUDFLARE_RUNNER_PATH = "/runner";

/**
 * A self-hosted harness-store-do Worker (its README: Run as a runner),
 * registered by its URL and its `HARNESS_TOKEN`. `GET <url>/runner` answers
 * `{ runner: "chealt-harness" }`; `POST <url>/runner/jobs` `{ jobId,
 * sessionId }` starts the job in the session's Durable Object.
 */
const createCloudflareProvider = ({ fetch }) => {
  const call = (url, secret, path, init = {}) =>
    fetch(`${url.replace(/\/+$/, "")}${CLOUDFLARE_RUNNER_PATH}${path}`, {
      ...init,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${secret}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
    });

  return {
    health: async ({ config, secret }) => {
      let response;
      try {
        response = await call(config.url, secret, "", {
          signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
        });
      } catch {
        return "The Worker can't be reached";
      }
      if (response.status === 401) {
        return "The Worker refused its access token; replace it";
      }
      const body = response.ok ? await response.json().catch(() => undefined) : undefined;
      if (body?.runner !== "chealt-harness") {
        return `The Worker isn't answering as a runner (HTTP ${response.status})`;
      }
      return body.ready === false
        ? "The Worker needs its HARNESS_RUNNER_TOKEN secret and a harness-cloud to call"
        : undefined;
    },
    verify: async ({ config, secret }) => {
      const response = await call(config.url, secret, "");
      if (!response.ok) {
        throw await providerError("Cloudflare runner", response, config.url);
      }
      const body = await response.json().catch(() => undefined);
      if (body?.runner !== "chealt-harness") {
        throw new Error(`${config.url} is not a chealt-harness runner Worker`);
      }
    },
    dispatch: async ({ job, runner, secret }) => {
      const response = await call(runner.config.url, secret, "/jobs", {
        method: "POST",
        body: JSON.stringify({ jobId: job.id, sessionId: job.sessionId }),
      });
      if (!response.ok) {
        throw await providerError("Cloudflare runner", response, `job ${job.id}`);
      }
    },
  };
};

/**
 * `{ dispatchers, verifiers, healthChecks }` for `createCloudHandler`, calling
 * the GitHub and Bitbucket APIs and the runner Workers with `fetch`.
 */
const createProviders = ({ fetch = (...args) => globalThis.fetch(...args) } = {}) => {
  const github = createGithubProvider({ fetch });
  const bitbucket = createBitbucketProvider({ fetch });
  const cloudflare = createCloudflareProvider({ fetch });
  return {
    dispatchers: {
      github: github.dispatch,
      bitbucket: bitbucket.dispatch,
      cloudflare: cloudflare.dispatch,
    },
    verifiers: {
      github: github.verify,
      bitbucket: bitbucket.verify,
      cloudflare: cloudflare.verify,
    },
    healthChecks: { cloudflare: cloudflare.health },
  };
};

export { BITBUCKET_JOB_VARIABLE, CLOUDFLARE_RUNNER_PATH, GITHUB_JOB_INPUT, createProviders };
