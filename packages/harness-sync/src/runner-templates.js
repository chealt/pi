/**
 * The workflow and pipeline an on-demand runner's repository needs, which run
 * `chealt-harness continue --job <id>`: written by `chealt-harness runner
 * add` and shown on the UI's Runners page.
 */
const GITHUB_WORKFLOW_PATH = ".github/workflows/chealt-continue.yml";
const BITBUCKET_PIPELINE_PATH = "bitbucket-pipelines.yml";
const DEFAULT_WORKFLOW = "chealt-continue.yml";
const DEFAULT_PIPELINE = "chealt-continue";

/** The GitHub Actions workflow the cloud dispatches with a `job_id` input. */
const githubWorkflow =
  () => `# Continues chealt-harness sessions on demand: the chealt cloud starts this
# workflow with a job id. Set up with \`chealt-harness runner add github\`.
# Secrets: CHEALT_SYNC_TOKEN (the runner's token) and your model provider's
# API key. Variable (optional): CHEALT_SYNC_URL, for a self-hosted cloud.
name: chealt continue

on:
  workflow_dispatch:
    inputs:
      job_id:
        description: The chealt-harness job to run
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
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - name: Continue the session
        run: npx --yes @chealt/harness-cli continue --job "$JOB_ID" --approve
        env:
          JOB_ID: \${{ inputs.job_id }}
          CHEALT_SYNC_TOKEN: \${{ secrets.CHEALT_SYNC_TOKEN }}
          CHEALT_SYNC_URL: \${{ vars.CHEALT_SYNC_URL }}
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

/** Where a GitHub workflow goes: its configured filename under `.github/workflows`. */
const githubWorkflowPath = (workflow = DEFAULT_WORKFLOW) => `.github/workflows/${workflow}`;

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
