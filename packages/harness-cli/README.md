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

### Branch update skill

The harness ships a skill that tells the agent how to bring a branch up to
date with its base or resolve pull request conflicts. By default it is
`rebase-branch`: `git fetch`, `git rebase origin/<base>`, resolve each
conflicting commit, run the tests, then `git push --force-with-lease`
(never a plain `--force`). Set `branchUpdate` in the config file
(`.pi/harness.json` or `<agentDir>/harness.json`) to choose:

```json
{ "branchUpdate": "merge" }
```

- `"rebase"` (default): the `rebase-branch` skill.
- `"merge"`: the `merge-branch` skill, which merges `origin/<base>` into
  the branch instead.
- `false`: no branch update skill.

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
- `durable-session`: `/new` starts a new durable session in the same
  store; pi's `/resume`, `/fork`, `/clone` and `/import` are refused. Pass
  `--session <id>` to open another session.

`--resume` continues an interrupted run on screen. pi's update notice is
off, since the harness pins its pi version.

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
`CHEALT_SYNC_TOKEN` is set, nothing is sent. On GitHub Actions the token
signs in as its owner; without it the workflow's OIDC token signs in
(`permissions: id-token: write`), but only to a server set with
`CHEALT_SYNC_URL`. Sync failures are logged and never fail the run.

The first harness a process opens takes `CHEALT_SYNC_TOKEN` and GitHub's
OIDC variables (`ACTIONS_ID_TOKEN_REQUEST_URL` and `_TOKEN`) out of
`process.env` ([`src/sync-env.js`](src/sync-env.js)): only its sync uses
them. The agent's tools, and whatever they run (tests, a pull request's
scripts), never see them, so they can't sync or act as the token's user.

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
