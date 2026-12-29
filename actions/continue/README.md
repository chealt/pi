# Continue a chealt-harness session

A public GitHub action that continues a synced pi session in a workflow. The
chealt cloud starts the workflow with a job id, and the action runs
`chealt-harness continue --job <id>` in the checkout.

## Set up

On [the Runners page](https://app.harness.chealt.com/runners), connect GitHub
and add a GitHub Actions runner with **Set up the repository**. This stores the
token and, when the workflow is not on the default branch, opens a pull request
with the workflow. Merge it if there is one, and store your model provider's
API key as an Actions secret.

To set up the repository by hand:

1. On [the Runners page](https://app.harness.chealt.com/runners), click
   **Connect GitHub**, and install the app on your repository. The app starts
   the workflow, so you don't need a personal access token.
2. Commit the workflow below to the default branch, as
   `.github/workflows/chealt-continue.yml`.
3. On the Runners page, clear **Set up the repository**, and add a GitHub
   Actions runner for the repository. Copy the token that it shows once.
4. Store that token as the `CHEALT_SYNC_TOKEN` Actions secret, and store your
   model provider's API key as another.

```yaml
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
  group: chealt-continue-${{ inputs.job_id }}

jobs:
  continue:
    runs-on: ubuntu-latest
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@v7
      - uses: chealt/pi/actions/continue@main
        with:
          job-id: ${{ inputs.job_id }}
          sync-token: ${{ secrets.CHEALT_SYNC_TOKEN }}
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

You never enter a job id. When you continue a session in the app, the cloud
creates a job, which is one run of that session on one runner, and starts the
workflow with its id. The workflow must have the `job_id` input for this. The
[setup docs](https://harness.chealt.com/docs/runners#github-actions) also
tell how to add a runner without the app.

## Inputs

| Input          | Default  | Use                                                                  |
| -------------- | -------- | -------------------------------------------------------------------- |
| `job-id`       | required | The job to run. Keep `${{ inputs.job_id }}`: the cloud fills it in   |
| `sync-token`   | required | The runner's own token                                               |
| `sync-url`     |          | The URL of a self-hosted harness-cloud                               |
| `version`      | `latest` | The version or npm tag of `@chealt/harness-cli`                      |
| `node-version` | `24`     | The Node.js version to install, or an empty string for the job's own |

Give your model provider's API key in the step's `env`, by the name that pi
reads, such as `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`.

## Security

- The action gets your secrets. To control when it changes, use the full SHA
  of a commit in place of `main`, and set `version` to a fixed version.
- The session trusts the extensions and settings in the checkout
  (`--approve`).
- The session can only read the repository with `contents: read`. To let it
  push commits, use `contents: write`.
