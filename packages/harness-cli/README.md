# @chealt/harness-cli

The `chealt-harness` CLI, the stdout/stderr activity log, and
`openDurableHarness` with Bun/Node defaults for the
[pi durable harness](https://www.npmjs.com/package/@chealt/harness).

## Install

```sh
npm install @chealt/harness-cli
```

## Use

```js
import { createHarnessLogger, openDurableHarness } from "@chealt/harness-cli";
```

`openDurableHarness` here defaults `cwd` to `process.cwd()` and the store
to `<agentDir>/harness/harness.sqlite` (`databasePath`), or a JSONL
directory with `storeDirectory`, loads the
[config file](https://github.com/chealt/pi/blob/main/packages/harness/README.md#config) with `loadHarnessConfig`, then
calls the one in `@chealt/harness-core`. `createHarnessLogger` is documented in
[`@chealt/harness`](https://github.com/chealt/pi/blob/main/packages/harness/README.md#logging).

### Rebase skill

The harness always ships the `rebase-branch` skill, so the agent brings a
branch up to date with its base, or resolves pull request conflicts, by
rebasing and never by merging: `git fetch`, `git rebase origin/<base>`,
resolve each conflicting commit, run the tests, then
`git push --force-with-lease` (never a plain `--force`).

### Simplified Technical English

By default, the agent writes English in the style of
[ASD-STE100 Simplified Technical English](https://www.asd-ste100.org/).
To turn it off, set `"simplifiedEnglish": false` in
`<agentDir>/harness.json` or the project's `.pi/harness.json`. See
[Config](https://github.com/chealt/pi/blob/main/packages/harness/README.md#config).

## CLI

```sh
npx chealt-harness "Explain the Worker's rate limiting"
npx chealt-harness --session 0198f3c2-... --resume
```

`chealt-harness --help` lists the options. `@chealt/harness` installs the
same bin. `--output <file>` writes the last assistant reply to a file, for
scripts that need the answer without the activity log.

## Interactive

With no prompt in a terminal, `chealt-harness` runs pi's own TUI
(`InteractiveMode` from `@earendil-works/pi-coding-agent`) on the durable
session from `openDurableRuntime`. It reuses pi's modules rather than a
copy, so it looks and behaves like `pi`, and a pi upgrade upgrades it. The
harness adds pi extensions:

- `harness-sync`: the sync state as one icon at the right end of the
  status bar (⊘ off, ! not signed in, ↻ syncing, ✓ synced, ✗ failed), next
  to the sign-in icon (● signed in, ○ signed out), with a link to the
  session in the web UI once synced, and `/sync`: `/sync on|off`,
  `/sync login|logout`, `/sync ui`.
  pi's own `/login` and `/logout` stay for model providers.
  While the TUI is not talking to the cloud (sync off or not signed in),
  it runs the web UI locally: the
  [harness server](https://github.com/chealt/pi/blob/main/packages/harness-server/README.md)
  API on 127.0.0.1 with a generated token over the CLI's session store,
  and the built
  [`@chealt/harness-ui`](https://github.com/chealt/pi/blob/main/packages/harness-ui/README.md)
  Node server pointed at it. The UI is on port 4321, or a free port when
  4321 is taken; the API is on a free port. The status bar links the
  session there ("UI (local)"), and so does `/sync ui`. Once sync is on
  and signed in, the local UI stops and the cloud link takes over. It also
  stops when the TUI quits, but keeps running through `/new`, and open tabs,
  local or cloud, follow the new session. It needs Bun and the built UI
  (`bun run build` in `packages/harness-ui`; `CHEALT_HARNESS_UI_ENTRY`
  points at another `dist/server/entry.mjs`). `localUi: false` turns it off,
  and a function replaces it. `startLocalServer` and `startLocalUi` start the
  pieces from code.
- `autosuggest`: suggestions as you type, like zsh-autosuggestions. While
  the cursor is at the end of the prompt, the rest of the newest earlier
  prompt that starts with what you typed shows dimmed after it; the
  editor's cursor right and line end keys (→, End, Ctrl+F, Ctrl+E) accept
  it, and its word right keys (Alt+→, Ctrl+→, Alt+F, so macOS Option+→ too)
  accept its next word. The prompts come from every
  session in the store, newest first, and fill ↑/↓ history too. They are
  re-read in the background every 30 seconds and after each run, one
  session per event loop tick and only the entries added since, so
  reading never blocks typing.
- `durable-session`: `/new` starts a new durable session in the same
  store; pi's `/resume`, `/fork`, `/clone` and `/import` are refused. Pass
  `--session <id>` to open another session.
- `upgrade`: `/upgrade` installs the latest `@chealt/harness-cli` and
  restarts on the same session; `/upgrade show-changes` lists the changelog
  entries between the installed version and the latest release.
- `herdr`: in a [herdr](https://herdr.dev) pane, the TUI shows up as the
  `chealt-harness` agent, with nothing to install. It is working during a
  run or a compaction (labelled "compacting"), blocked while a dialog is
  open or the last reply ends with a question, and otherwise idle, which
  herdr shows as done until you view the pane. herdr's notifications and
  `herdr agent wait` follow from that. The session's name is the pane's
  title, and `$model`, `$thinking` and `$context` are tokens for herdr's
  sidebar rows. Quitting clears the pane, and `/new` moves it to the new
  session. After a herdr restart, herdr 0.9.2 or later reopens the
  session in its pane with `--resume`. Other extensions can report a block
  with `pi.events.emit("herdr:blocked", { active, label })`. The extension
  `herdr integration install pi` adds is for pi, and the harness skips it.

Sessions compact automatically above 250,000 tokens, also on models with a
larger context window; `compaction.reserveTokens` in pi's `settings.json`
[overrides that](https://github.com/chealt/pi/blob/main/packages/harness/README.md#compaction).

`--resume` continues an interrupted run on screen. pi's update notice is
off, since the harness pins its pi version.

On macOS, `Shift+Enter` inserts a newline even in terminals that send a plain
Return or `Alt+Enter` for it, by checking the local Shift key state, as pi
does in Apple Terminal.

## Sync

Sync is on by default. Sign the machine in once:

```sh
npx chealt-harness login
```

Open the printed URL in any browser (this machine's or your phone's), sign
in with your passkey (or register), and approve the code. The token is
stored in `<agentDir>/harness/sync.json`; `chealt-harness logout` forgets
it.

Once signed in, `openDurableHarness` pushes the session during every turn
(before each model request), after every prompt and resume and before
closing, so the cloud has a snapshot of every run while it runs and after
it ends. During a run it also streams the agent's events (the reply as
it's written, tool calls and their results) to the web UI, through the
client of the last successful push, so they're encrypted when sync is. The
run's first events may be dropped, until its first push finishes. The
closing push marks the session idle, even when it stopped mid-turn.
The server is `CHEALT_SYNC_URL`, the one `login` stored, or the deployed
harness-cloud (`DEFAULT_SYNC_URL`). Until the machine is signed in, or
`CHEALT_SYNC_TOKEN` is set, nothing is sent. In CI, set
`CHEALT_SYNC_TOKEN` to a sync token from the UI's `/tokens` (push only), or
to an on-demand runner's own token from `chealt-harness runner add` (see
[On-demand runners](#on-demand-runners)); it signs in as its owner. Sync
failures are logged and never fail the run.

The first harness a process opens takes `CHEALT_SYNC_TOKEN` out of
`process.env` ([`src/sync-env.js`](src/sync-env.js)): only its sync uses
it. The agent's tools, and whatever they run (tests, a pull request's
scripts), never see it, so they can't sync or act as the token's user.

### Bitbucket Pipelines

`chealt-harness` runs in a Pipelines step like any other command. Store a
sync token from the UI's `/tokens` as a secured repository variable named
`CHEALT_SYNC_TOKEN` (Repository settings → Repository variables, "Secured"
checked); sync signs in with it, no OIDC. Add the model provider's key the
same way. A minimal `bitbucket-pipelines.yml`:

```yaml
image: node:22

pipelines:
  custom:
    agent:
      - variables:
          - name: PROMPT
      - step:
          name: Run the harness
          script:
            - npx --yes @chealt/harness-cli "$PROMPT"
```

Sessions synced from a step record `origin.runtime` `bitbucket-pipelines`,
`origin.repo` from `BITBUCKET_REPO_FULL_NAME` (`workspace/repo`) and
`origin.runId` from `BITBUCKET_BUILD_NUMBER`. The web UI lists them under
that source and links their commits and `#n` references to bitbucket.org.

Each session records the commits, issues and pull requests its `bash`
calls produced (`git commit`, `git push`, `gh pr create`, `gh issue
create`, Bitbucket Cloud API PR/issue creation, and on Bitbucket and Jira
`twg` and `acli`, see harness-core), and the session page in the web UI
lists them. Sessions from before that was recorded get them once, when a
harness first opens after the upgrade
([`src/backfill-artifacts.js`](src/backfill-artifacts.js),
with a marker in `<agentDir>/harness/artifacts-backfill.json`): it records
them in every local session before the session opens, then re-pushes every
session it read that the server already has, in the background, so their
metadata gets the fields this version records. A session that was never
synced stays local. Backfill version 2 also records their artifact events
(what each tool call did to them, see harness-core); version 3 re-pushes
the metadata of every session, so sessions synced before then get their
`toolCalls` and `artifactEvents` too; version 4 re-pushes them all again,
for the times of their tool calls; version 5 resolves commits' abbreviated
SHAs so their links use the full SHA GitHub serves; version 6 records
Bitbucket Cloud artifacts and re-pushes every session's metadata; version 7
picks up PRs and Jira work items from `twg` and `acli`; version 8
re-pushes every session's metadata, so the ones waiting for their user's
answer say so (`waitingForUser`); version 9 does it again, so the ones
another session replaced no longer do. `backfillArtifacts: false` skips it.

At the end of every turn, the harness records the working tree's git state
(origin remote, branch, HEAD and the number of uncommitted files) as a
custom entry when it changed ([`src/git-state.js`](src/git-state.js)), so
the synced metadata has it as `git`. Code isn't carried when a session
continues on another runner, and the UI warns about uncommitted changes
from it. `gitState: false` skips it.

### Continuing a session on a runner

`chealt-harness continue --job <id>` is what every runner (a device, a
GitHub workflow, a Bitbucket pipeline or a Cloudflare Worker) runs for a
job that harness-cloud's `POST /v1/sessions/:id/continue` created: it
claims the job, which leases the session to this runner's token so nobody
else pushes to it; pulls the session into the store (`--db` or `--store`);
resumes it and sends the job's prompt, if any, while it renews the lease;
pushes it on close and finishes the job, as failed when the run threw. It
runs in `--cwd` (the current directory by default), and needs a signed-in
machine or `CHEALT_SYNC_TOKEN` set to a device token or a CI runner's own
token: a sync token can't pull. See [`src/continue.js`](src/continue.js).

A device runs `chealt-harness daemon [--repo <dir,dir>] [--root <dir,dir>]`
to stay available for continuing sessions. When it starts, it adds the
device to your runners. It reports its presence and the repositories it
offers, each with its `origin` remote, to the sync server every 15 seconds:
the `--repo` directories and the git clones up to three directories under
each `--root`, found when it starts (the current directory without either;
200 at most). It runs the
jobs queued for its device runner with `continue --job` in the clone of the
session's repository. A device that stops reporting (asleep, offline)
shows as unavailable within 45 seconds, and one whose daemon exits (Ctrl-C,
`SIGTERM`) at once; a session whose repository it doesn't offer can't
continue on it. It needs the device signed in with
`chealt-harness login`. See [`src/daemon.js`](src/daemon.js).

`chealt-harness daemon install`, with the same options, runs it in the
background and at every login: a launchd agent on macOS (logging to
`~/Library/Logs/chealt-harness-daemon.log`) or a systemd user unit on Linux
(`journalctl --user -u chealt-harness-daemon.service`). Install again to
change the options, and `chealt-harness daemon uninstall` stops and removes
it. The service only gets your `PATH`, not the rest of your shell's
environment: sign in to your model provider with `/login` in the TUI instead
of an API key variable. See
[`src/daemon-service.js`](src/daemon-service.js).

### On-demand runners

A GitHub repository or a Bitbucket repository can be a runner: the cloud
starts its workflow or pipeline when a job needs it, and that runs
`chealt-harness continue --job <id>` in the repository's checkout.

For GitHub, prefer the GitHub connection: connect GitHub and add the runner
on the UI's Runners page, which needs no access token, and use the
[`chealt/pi/actions/continue`](../../actions/continue/README.md) action in
the workflow. The [setup docs](https://harness.chealt.com/docs/runners#github-actions)
have the steps. The CLI adds a runner with a token instead:

`chealt-harness runner add github` (`--repository owner/name`, `--workflow`,
a `.yml` or `.yaml` filename without a directory, default
`chealt-continue.yml`) or `chealt-harness runner add bitbucket`
(`--workspace`, `--repository`, `--pipeline`, default `chealt-continue`)
adds one, on `--ref` or the default branch, named `--label`. It asks for
what is missing and for the provider token: a fine-grained GitHub token
with Actions: Read and write on the repository, or a Bitbucket repository
access token with Repository: Read and Pipelines: Write (or
`$CHEALT_RUNNER_SECRET`). The cloud
checks the token before it saves the runner, stores it encrypted, and
answers the runner's own API token, printed once: store it as the
`CHEALT_SYNC_TOKEN` secret (GitHub) or secured variable (Bitbucket), with
your model provider's API key. It only runs that runner's jobs, and is
revoked when you remove the runner. The command offers to write the template
into `--cwd` (`--write`, `--no-write`):

- GitHub: `.github/workflows/<workflow>` (default
  `chealt-continue.yml`), a `workflow_dispatch` workflow with a `job_id`
  input, which it gives to the action;
- Bitbucket: `bitbucket-pipelines.yml` with a `chealt-continue` custom
  pipeline taking a `CHEALT_JOB_ID` variable. When the file exists, merge
  the pipeline from `chealt-harness runner template bitbucket` (add
  `--pipeline <name>` for a custom pipeline name).

A self-hosted [harness-store-do](../harness-store-do/README.md#run-as-a-runner)
Worker can be a runner too: `chealt-harness runner add cloudflare --url
https://…` asks for the Worker's `HARNESS_TOKEN`, which the cloud checks
against the Worker before it saves the runner. Store the printed token as
the Worker's `HARNESS_RUNNER_TOKEN` secret (`wrangler secret put
HARNESS_RUNNER_TOKEN`). The cloud then hands the Worker each job, and the
session's Durable Object continues it.

`chealt-harness runner list` lists the runners, and
`chealt-harness runner remove <id>` removes one. In the TUI, `/runner`
(`/runner add github`, `/runner add bitbucket`, `/runner add cloudflare`,
`/runner remove <id>`)
does the same, asking in dialogs. See [`src/runner.js`](src/runner.js).

Switching it off:

- at startup: `--no-sync` (`sync: false`), or `CHEALT_SYNC=off`;
- in the TUI: `/sync off`, and `/sync on` to turn it back on (which pushes
  what it missed). `/sync` shows the state, and `/sync login` and
  `/sync logout` sign in and out with no restart.

`harness.setSync(enabled)` and `harness.syncState()` do the same from code.
`createHarnessSync` is the extension itself, for other hosts.
A client from `createSyncClient` passed as `sync` is used instead. See
[`@chealt/harness-sync`](https://github.com/chealt/pi/blob/main/packages/harness-sync/README.md#automatic-sync).

## Contributing

See [DEVELOPMENT.md](https://github.com/chealt/pi/blob/main/packages/harness-cli/DEVELOPMENT.md).
