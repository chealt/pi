# pi

The pi coding agent's durable harness, plus the shared development tooling
for this repository.

## Packages

| Package                                        | Contents                                                      |
| ---------------------------------------------- | ------------------------------------------------------------- |
| [`packages/harness`](packages/harness)         | `@chealt/harness`: a durable session store and harness for pi |
| [`packages/issue-agent`](packages/issue-agent) | `@chealt/issue-agent`: deliver an issue or split it           |
| [`packages/pi-config`](packages/pi-config)     | `@chealt/pi-config`: the pi extensions, prompts and settings  |
| `packages/dev-config`                          | Shared oxlint, oxfmt, Biome and rumdl configuration           |
| `packages/biome-plugin-css-units`              | Biome GritQL plugin used by the shared Biome configuration    |

The harness is documented in
[packages/harness/README.md](packages/harness/README.md). The issue
workflow is documented in
[packages/issue-agent/README.md](packages/issue-agent/README.md).

## Development

This repository uses [Bun](https://bun.sh) workspaces.

```sh
bun install
bun run lint
bun run format:check
bun run test
```

Run the harness:

```sh
bun run start "Explain the Worker's rate limiting"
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

The workflow uses [release-please](https://github.com/googleapis/release-please)
to keep a release pull request up to date on `main`. The pull request bumps
`packages/harness/package.json`, writes `packages/harness/CHANGELOG.md` from
conventional commits, and, when merged, tags the release and creates the
GitHub release. The same workflow then checks out the tag and runs
`npm publish --provenance --access public` in `packages/harness`.

### One-time setup

1. On npm, open the `@chealt/harness` package settings, choose **Trusted
   publishing**, and add a GitHub Actions publisher:
   - Organization: `chealt`
   - Repository: `pi`
   - Workflow filename: `harness.yml`
   - Environment: `npm`
2. In the GitHub repository, create an environment named `npm` (Settings →
   Environments). Add protection rules if desired; the publish job uses this
   environment.
3. Ensure GitHub Actions may create pull requests (Settings → Actions →
   General → Workflow permissions).

After that, merge the release pull request that release-please opens. The
merge creates the release and publishes the new version. Ordinary merges to
`main` only update the release pull request.

The publish job needs npm CLI 11.5.1 or newer, which the `engines.node`
version in `package.json` provides, and the `id-token: write` permission for
OIDC. It must not set `NPM_TOKEN`.

## CI

Each package has its own workflows. A workflow belongs to the package it
checks or releases, never to a task shared across packages, and a package's
release work stays in the workflow that already checks it:

- `.github/workflows/harness.yml` — lint, formatting and unit tests for
  `packages/harness`, plus its release pull requests, changelog, GitHub
  releases and npm publish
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
