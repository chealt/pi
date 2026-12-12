# CI

Each package has its own workflows. A workflow belongs to the package it
checks or releases, never to a task shared across packages, and a package's
release work stays in the workflow that already checks it:

- `.github/workflows/<package>.yml` — lint, formatting and unit tests for
  each of `packages/harness`, `packages/harness-*`, `packages/pi-ui-components`
  and `packages/harness-ui` (which also runs `astro check` and the
  Cloudflare build). Each runs only when the package or a workspace package
  it depends on changed. The workflows of published packages also hold
  their release: changelog, GitHub release and npm publish (see
  [Releasing](RELEASING.md))
- `.github/workflows/harness-cloud-deploy.yml` — deploys
  `packages/harness-cloud` to Cloudflare
- `.github/workflows/harness-ui-deploy.yml` — deploys `packages/harness-ui`
  to Cloudflare as the `chealt-harness-ui` Worker
- `.github/workflows/issue-agent-ci.yml` — lint, formatting and unit tests
  for `packages/issue-agent`
- `.github/workflows/issue-agent.yml` — the issue workflow itself, which
  runs on `issues.opened`, and on `issues.unlabeled` when `agent:blocked`
  is removed
- `.github/workflows/pi-config.yml` — lint and formatting for
  `packages/pi-config`
- `.github/workflows/dev-config.yml` — lint and formatting for
  `packages/dev-config`, plus workspace formatting and Markdown lint
- `.github/workflows/biome-plugin-css-units.yml` — formatting for
  `packages/biome-plugin-css-units`
- `.github/workflows/css-sustainability-check.yml` — reviews pull requests
  that change CSS against the [CSS guidelines](CSS_GUIDELINES.md)
