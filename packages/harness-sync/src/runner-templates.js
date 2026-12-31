/**
 * The workflow and pipeline an on-demand runner's repository needs, which run
 * `chealt-harness continue --job <id>`: written by `chealt-harness runner
 * add` and shown on the UI's Runners page.
 */
const GITHUB_WORKFLOW_PATH = ".github/workflows/chealt-continue.yml";
const BITBUCKET_PIPELINE_PATH = "bitbucket-pipelines.yml";
const DEFAULT_WORKFLOW = "chealt-continue.yml";
const DEFAULT_PIPELINE = "chealt-continue";

/** The public action that runs a job (actions/continue in this repository). */
const GITHUB_ACTION = "chealt/pi/actions/continue@main";

/** The GitHub Actions workflow the cloud dispatches with a `job_id` input. */
const githubWorkflow =
  () => `# Continues chealt-harness sessions on demand: the chealt cloud starts this
# workflow with a job id. Setup: https://harness.chealt.com/docs/runners
# Secrets: CHEALT_SYNC_TOKEN (the runner's token) and your model provider's
# API key. Variable (optional): CHEALT_SYNC_URL, for a self-hosted cloud.
name: chealt continue

on:
  workflow_dispatch:
    inputs:
      job_id:
        description: Filled in by the chealt cloud when you continue a session
        required: true

permissions:
  contents: read

concurrency:
  group: chealt-continue-\${{ inputs.job_id }}

jobs:
  continue:
    runs-on: ubuntu-latest
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@v7
      - uses: ${GITHUB_ACTION}
        with:
          job-id: \${{ inputs.job_id }}
          sync-token: \${{ secrets.CHEALT_SYNC_TOKEN }}
          sync-url: \${{ vars.CHEALT_SYNC_URL }}
        env:
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
          OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
`;

/** The Bitbucket custom pipeline the cloud runs with a `CHEALT_JOB_ID` variable. */
const bitbucketPipeline = (
  name = DEFAULT_PIPELINE
) => `# Continues chealt-harness sessions on demand: the chealt cloud runs this
# custom pipeline with a job id. Set up with \`chealt-harness runner add
# bitbucket\`. Secured repository variables: CHEALT_SYNC_TOKEN (the runner's
# token) and your model provider's API key, such as ANTHROPIC_API_KEY;
# optionally CHEALT_SYNC_URL, for a self-hosted cloud.
pipelines:
  custom:
    ${name}:
      - variables:
          - name: CHEALT_JOB_ID
      - step:
          name: Continue the session
          image: node:24
          max-time: 60
          script:
            - npx --yes @chealt/harness-cli continue --job "$CHEALT_JOB_ID" --approve
`;

/** Valid GitHub Actions workflow filenames, without a directory. */
const WORKFLOW_FILE = /^[\w.-]+\.ya?ml$/;

/** Where a GitHub workflow goes: its configured filename under `.github/workflows`. */
const githubWorkflowPath = (workflow = DEFAULT_WORKFLOW) => {
  if (!WORKFLOW_FILE.test(workflow)) {
    throw new Error(`${workflow} is not a workflow filename, such as run.yml`);
  }
  return `.github/workflows/${workflow}`;
};

/**
 * The template for a `github` or `bitbucket` runner with this config, and
 * where it goes in the repository: `{ path, content }`.
 */
const runnerTemplate = (kind, { pipeline, workflow } = {}) =>
  kind === "github"
    ? { path: githubWorkflowPath(workflow), content: githubWorkflow() }
    : { path: BITBUCKET_PIPELINE_PATH, content: bitbucketPipeline(pipeline) };

export {
  BITBUCKET_PIPELINE_PATH,
  DEFAULT_PIPELINE,
  DEFAULT_WORKFLOW,
  GITHUB_WORKFLOW_PATH,
  bitbucketPipeline,
  githubWorkflow,
  runnerTemplate,
};
