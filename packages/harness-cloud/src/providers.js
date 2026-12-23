/**
 * The on-demand CI runners (README: Runners and jobs): a GitHub Actions
 * `workflow_dispatch` workflow and a Bitbucket Pipelines custom pipeline,
 * both running `chealt-harness continue --job <id>`. For each kind,
 * `verify({ config, secret })` checks the provider token before the runner
 * is saved, and `dispatch({ job, runner, secret })` starts the workflow or
 * pipeline with the job's id. Both throw an `Error` the provider's answer
 * explains.
 */

const GITHUB_API = "https://api.github.com";
const BITBUCKET_API = "https://api.bitbucket.org/2.0";

/** The input and variable that carry the job id to the workflow or pipeline. */
const GITHUB_JOB_INPUT = "job_id";
const BITBUCKET_JOB_VARIABLE = "CHEALT_JOB_ID";

const providerError = async (provider, response, what) => {
  let detail = "";
  try {
    const body = await response.json();
    detail = body?.message ?? body?.error?.message ?? "";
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
  return new Error(`${provider} ${what}: ${reason}${detail === "" ? "" : ` (${detail})`}`);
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

/**
 * `{ dispatchers, verifiers }` for `createCloudHandler`, calling the GitHub
 * and Bitbucket APIs with `fetch`.
 */
const createProviders = ({ fetch = (...args) => globalThis.fetch(...args) } = {}) => {
  const github = createGithubProvider({ fetch });
  const bitbucket = createBitbucketProvider({ fetch });
  return {
    dispatchers: { github: github.dispatch, bitbucket: bitbucket.dispatch },
    verifiers: { github: github.verify, bitbucket: bitbucket.verify },
  };
};

export { BITBUCKET_JOB_VARIABLE, GITHUB_JOB_INPUT, createProviders };
