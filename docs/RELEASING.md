# Releasing

The published packages are released to npm by their own workflows using
npm trusted publishing. No npm token is stored in the repository.

| Package                         | Workflow                    | Tag format                          |
| ------------------------------- | --------------------------- | ----------------------------------- |
| `@chealt/harness-store`         | `harness-store.yml`         | `harness-store-v${version}`         |
| `@chealt/harness-core`          | `harness-core.yml`          | `harness-core-v${version}`          |
| `@chealt/harness-server`        | `harness-server.yml`        | `harness-server-v${version}`        |
| `@chealt/harness-sync`          | `harness-sync.yml`          | `harness-sync-v${version}`          |
| `@chealt/harness-cli`           | `harness-cli.yml`           | `harness-cli-v${version}`           |
| `@chealt/harness`               | `harness.yml`               | `v${version}`                       |
| `@chealt/harness-ui-components` | `harness-ui-components.yml` | `harness-ui-components-v${version}` |

A release job that is held back has `if: false &&` and a comment saying
why.

Releases run one at a time, in this order: store, core, server, sync,
cli, harness, then harness-ui-components. Each release job first runs
`scripts/wait-for-release.sh` with the previous package's workflow: it
waits for that workflow's run on the same commit to finish, then
fast-forwards to `main`. Without it the workflows release in parallel
from the same commit, so a package pins the versions its dependencies had
before their release, and a release that finds `main` moved on skips
publishing.

A commit can still land on `main` while a release runs, and then the
release commit is rejected on push, before anything is tagged. The
release step runs `scripts/release.sh`, which handles it:

- If a commit that triggers CI landed, it passes without releasing. That
  commit's release run releases every commit since the last tag, so none
  is skipped.
- If only `[skip ci]` release commits of other packages landed, no run
  follows them, so it resets to the new `main` and releases again, up to
  four times.

GitHub can also reject the push while `main` did not move, for example
while the release deploy key's rule set bypass catches up or another
process briefly holds the branch. Nothing is tagged or published before
the release commit is pushed, so that attempt left nothing behind on
`main`; `release.sh` resets the local release commit and retries after 60
seconds (set `RELEASE_RETRY_DELAY` to change the delay). If the push is
still rejected after the retries, it fails and names the deploy key and
the rule set bypass (see [One-time setup](#one-time-setup)).

The GitHub API can also be briefly unavailable, for example with a 503 while
semantic-release verifies the release, and the SSH connection to GitHub can
time out. That fails before anything is committed or tagged, so `release.sh`
retries from the same `main` after 60 seconds as well. The git pull, fetch
and tag deletion commands also retry transient connection failures (four
attempts, 10 seconds apart by default). `wait-for-release.sh` retries its
GitHub API calls in the same way.

semantic-release does not release from a checkout that is behind `main`:
it logs that a new version won't be published and passes. `release.sh`
fast-forwards to `main` before every attempt and treats that skip like a
rejected push, so the first package in the order, which has no previous
release to wait for, cannot skip a release silently. If `main` moved while
the attempt ran, the skip is handled like any other commit that landed:
the release retries on the new `main` when only `[skip ci]` release commits
arrived and passes otherwise.

It fails when `main` did not move for another reason or already contains
the release commit.

Every push to `main` is a release candidate. Once the package's lint,
formatting and tests pass, its release job runs
[semantic-release](https://semantic-release.gitbook.io/semantic-release/)
with the package's `.releaserc.mjs`, if commits since the package's last
release changed it. It determines the next version from conventional
commits, writes the package's `CHANGELOG.md`, commits the changelog and
version bump as `chore(release): <package>@<version> [skip ci]`, tags the
release, creates the GitHub release and publishes with provenance.
Feature and fix commits follow SemVer; every other commit type produces
a patch release. There is no release pull request.

A package is also released when the workspace packages it depends on were
released, even if no commit changed it. semantic-release-monorepo only
analyzes commits that touch the package, but the published package pins
its workspace dependencies (see below), so its latest version would keep
the old ones. `scripts/release-dependency-updates.mjs`, a plugin in each
`.releaserc.mjs`, compares the ranges the package would pin now with those
of its last release, asks for a patch release when they differ and lists
the updates in the release notes. It derives the last release's manifest
from its tag: it reads `package.json` at the tag and pins its `workspace:`
ranges with the workspace versions at that commit, the way
`rewrite-workspace-deps.mjs` did before publishing. It does not fetch the
manifest from the registry: npm serves a published version only after a
few minutes, so asking the registry right after the dependency's release
would answer 404 and fail the run. semantic-release-monorepo imports
plugins from its own location in `node_modules`, so the configs pass the
plugin's absolute path.

`npm publish` does not rewrite `workspace:` dependency ranges. Each
`.releaserc.mjs` runs `scripts/rewrite-workspace-deps.mjs` as its
`publishCmd`, which replaces them with the current versions of the
workspace packages before `@semantic-release/npm` publishes: an exact
version for `workspace:*`, `^version` for `workspace:^`, and `~version`
for `workspace:~`.

Only published versions are tagged. semantic-release commits the version
bump and pushes the tag before it publishes, so:

- Each `.releaserc.mjs` runs `scripts/verify-release.mjs` as its
  `verifyReleaseCmd`, before anything is committed or tagged. It rewrites
  the `workspace:` ranges, runs `scripts/verify-packed.mjs`, and restores
  `package.json`. `verify-packed.mjs` packs the package, installs the
  tarball into an empty project, and resolves every export and every bare
  import in the shipped files. npm accepts a publish immediately but serves
  the version only after a few minutes, so instead of waiting for the
  registry, the workspace packages the package depends on are packed from
  the same commit and installed alongside it; other dependencies come from
  the registry. A dependency that lacks an entry point the package imports
  (`ERR_PACKAGE_PATH_NOT_EXPORTED`) fails the release untagged.
- If the release still fails after tagging (for example `npm publish`
  itself), the workflow runs `scripts/untag-unpublished.sh`, which deletes
  the package's tag at `HEAD` when its version is not on npm. The next
  release run then retries that version.

## One-time setup

For each new package:

1. Publish the first version once. npm only allows a trusted publisher for
   a package that already exists. From `main`:

   ```sh
   cd packages/<package>
   node ../../scripts/rewrite-workspace-deps.mjs .
   npm publish --access public --provenance=false
   git checkout package.json
   git tag <package>-v0.1.0
   git push origin <package>-v0.1.0
   ```

   The tag (in the package's tag format) gives semantic-release the
   version to start from. This is the only publish that does not use
   trusted publishing.

2. Add a trusted publisher for the package's workflow, with **npm
   publish** allowed. Staged publishing alone is not enough because
   semantic-release runs `npm publish`. This needs npm 11.15+ and 2FA on
   the account:

   ```sh
   npm trust github @chealt/<package> \
     --file <package>.yml \
     --repo chealt/pi \
     --env npm \
     --allow-publish
   ```

   The same can be set on npm under the package's settings, **Trusted
   publishing**.

For the repository, once:

1. Create an environment named `npm` (Settings → Environments). Add
   protection rules if desired; the release jobs use this environment.

2. The `main` ruleset requires pull requests, and `GITHUB_TOKEN` cannot
   bypass a ruleset, so the release jobs push the changelog and version
   commit over SSH with a deploy key:
   - Generate a key pair:
     `ssh-keygen -t ed25519 -N "" -C "chealt/pi release" -f release-key`.
   - Add `release-key.pub` as a deploy key with **Allow write access**
     (Settings → Deploy keys).
   - Add the contents of `release-key` as the secret `RELEASE_DEPLOY_KEY` in
     the `npm` environment, then delete both files.
   - In the `main` ruleset (Settings → Rules → Rulesets), add **Deploy
     keys** to the bypass list with **Always**. Tags need nothing: the
     ruleset only covers the default branch.
   - Limit the `npm` environment's deployment branches to `main`.

The release jobs need npm CLI 11.5.1 or newer, which the `engines.node`
version in `package.json` provides, and the `id-token: write` permission
for OIDC. They must not set `NPM_TOKEN`.
