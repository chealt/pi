# pi

The pi coding agent's durable harness, plus the shared development tooling
for this repository.

## Packages

| Package                                                  | Contents                                                         |
| -------------------------------------------------------- | ---------------------------------------------------------------- |
| [`packages/harness`](packages/harness)                   | `@chealt/harness`: a durable session store and harness for pi    |
| [`packages/harness-store`](packages/harness-store)       | `@chealt/harness-store`: `SessionStore`, SQLite and JSONL stores |
| [`packages/harness-core`](packages/harness-core)         | `@chealt/harness-core`: the runtime-agnostic durable harness     |
| [`packages/harness-cli`](packages/harness-cli)           | `@chealt/harness-cli`: the `chealt-harness` CLI and activity log |
| [`packages/harness-server`](packages/harness-server)     | `@chealt/harness-server`: the HTTP + SSE session API             |
| [`packages/harness-sync`](packages/harness-sync)         | `@chealt/harness-sync`: push and pull sessions to the cloud      |
| [`packages/harness-cloud`](packages/harness-cloud)       | `@chealt/harness-cloud`: the Cloudflare sync server              |
| [`packages/harness-store-do`](packages/harness-store-do) | `@chealt/harness-store-do`: the harness on Durable Objects       |
| [`packages/pi-ui-components`](packages/pi-ui-components) | `@chealt/pi-ui-components`: the UI's components and elements     |
| [`packages/pi-ui-astro`](packages/pi-ui-astro)           | `@chealt/pi-ui-astro`: the harness UI, an Astro SSR app          |
| [`packages/issue-agent`](packages/issue-agent)           | `@chealt/issue-agent`: deliver an issue or split it              |
| [`packages/pi-config`](packages/pi-config)               | `@chealt/pi-config`: the pi extensions, prompts and settings     |
| `packages/dev-config`                                    | Shared oxlint, oxfmt, Biome and rumdl configuration              |
| `packages/biome-plugin-css-units`                        | Biome GritQL plugin used by the shared Biome configuration       |

The harness is documented in
[packages/harness/README.md](packages/harness/README.md). The issue
workflow is documented in
[packages/issue-agent/README.md](packages/issue-agent/README.md).

The planned architecture (local, GitHub Actions and Cloudflare runtimes,
cloud sync, and the UI) and the order of work are in
[docs/architecture.md](docs/architecture.md). Tests follow the
[testing guidelines](docs/TESTING_GUIDELINES.md), and CSS follows the
[CSS guidelines](docs/CSS_GUIDELINES.md).

## Development

This repository uses [Bun](https://bun.sh) workspaces.

```sh
bun install
bun run lint
bun run format:check
bun run test
```

### Running pi

Everything in this repository that runs pi, locally and in CI, goes
through the durable harness (`chealt-harness`), not the `pi` CLI, so every
run is stored durably and pushed to the cloud sync server.
`bun run lint:harness` fails on a direct `pi` call in a workflow or script.

Set it up once per machine:

```sh
bun link --cwd packages/harness-cli   # puts chealt-harness on the PATH
export CHEALT_SYNC_URL=https://sync.example.com
bun packages/harness-sync/src/cli.js login
```

Then use `chealt-harness` where you would use `pi`:

```sh
chealt-harness                                     # interactive
chealt-harness "Explain the Worker's rate limiting"
bun run start "Explain the Worker's rate limiting" # without bun link
```

Run the issue agent on one issue:

```sh
GITHUB_REPOSITORY=chealt/pi ISSUE_NUMBER=42 bun run issue-agent
```

### Comments

Comment only what the code cannot say: a workaround, a GitHub quirk, the
reason the obvious implementation is wrong. Say _why_, never _what_ the
next line does — that belongs in a name, a test, or this README. Past a
couple of lines it is documentation, so move it into the package README
and leave a pointer at most. This applies to everyone, including the
issue agent: the workarounds it discovers are worth a README paragraph,
not a paragraph above the line that needs them.

## Releasing

`@chealt/harness` is published to npm by
`.github/workflows/harness.yml` using npm trusted publishing. No npm token is
stored in the repository.

The release job is paused until #70: `@chealt/harness` now depends on
`@chealt/harness-store`, `@chealt/harness-core` and `@chealt/harness-cli`
through `workspace:*`, and those packages need publishing first.

Every push to `main` is a release candidate. Once the harness lint, formatting
and tests pass, the release job runs
[semantic-release](https://semantic-release.gitbook.io/semantic-release/) if
commits since the last release changed `packages/harness`. It determines the
next version from conventional commits, writes
`packages/harness/CHANGELOG.md`, commits the changelog and version bump, tags
the release, creates the GitHub release and publishes with provenance. Feature
and fix commits follow SemVer; every other commit type produces a patch
release. There is no release pull request.

### One-time setup

1. After merging this workflow, publish the first version once. npm only
   allows a trusted publisher for a package that already exists. From `main`:

   ```sh
   cd packages/harness
   npm publish --access public --no-provenance
   git tag v0.1.0
   git push origin v0.1.0
   ```

   The tag gives semantic-release the version to start from. This is the only
   publish that does not use trusted publishing.

2. On npm, open the `@chealt/harness` package settings, choose **Trusted
   publishing**, and add a GitHub Actions publisher:
   - Organization: `chealt`
   - Repository: `pi`
   - Workflow filename: `harness.yml`
   - Environment: `npm`
   - Allowed actions: enable **npm publish**. Staged publishing alone is not
     enough because semantic-release runs `npm publish`.

   The same configuration can be created from the CLI:

   ```sh
   npm trust github @chealt/harness \
     --file harness.yml \
     --repo chealt/pi \
     --env npm \
     --allow-publish
   ```

3. In the GitHub repository, create an environment named `npm` (Settings →
   Environments). Add protection rules if desired; the release job uses this
   environment.

4. The `main` ruleset requires pull requests, and `GITHUB_TOKEN` cannot
   bypass a ruleset, so the release job pushes the changelog and version
   commit as a GitHub App:
   - Create a GitHub App (organization settings → Developer settings →
     GitHub Apps) with webhooks off and the repository permissions
     Contents, Issues and Pull requests set to read and write. Install it
     on `chealt/pi` only.
   - In the `npm` environment, add the variable `RELEASE_APP_ID` (the App
     ID) and the secret `RELEASE_APP_PRIVATE_KEY` (a private key generated
     for the app).
   - In the `main` ruleset (Settings → Rules → Rulesets), add the app to
     the bypass list with **Always**. Tags need nothing: the ruleset only
     covers the default branch.
   - Limit the `npm` environment's deployment branches to `main`.

The release job needs npm CLI 11.5.1 or newer, which the `engines.node`
version in `package.json` provides, and the `id-token: write` permission for
OIDC. It must not set `NPM_TOKEN`.

## CI

Each package has its own workflows. A workflow belongs to the package it
checks or releases, never to a task shared across packages, and a package's
release work stays in the workflow that already checks it:

- `.github/workflows/<package>.yml` — lint, formatting and unit tests for
  each of `packages/harness`, `packages/harness-*`, `packages/pi-ui-components`
  and `packages/pi-ui-astro` (which also runs `astro check` and the
  Cloudflare build). Each runs only when the package or a workspace package
  it depends on changed. `harness.yml` also holds the (paused)
  `@chealt/harness` release: changelog, GitHub release and npm publish
- `.github/workflows/harness-cloud-deploy.yml` — deploys
  `packages/harness-cloud` to Cloudflare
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

## License

Licensed under the [GNU Affero General Public License v3.0 only](LICENSE).
