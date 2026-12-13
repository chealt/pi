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

## CLI

```sh
npx chealt-harness "Explain the Worker's rate limiting"
npx chealt-harness --session 0198f3c2-... --resume
```

`chealt-harness --help` lists the options. `@chealt/harness` installs the
same bin. `--output <file>` writes the last assistant reply to a file, for
scripts that need the answer without the activity log.

## Local UI

```sh
npx chealt-harness ui --port 4321
```

runs the web UI on this machine, with no Cloud sign-in: it starts the
[harness server](https://github.com/chealt/pi/blob/main/packages/harness-server/README.md)
API on 127.0.0.1 (a random port and a generated token) over the same
session store as the CLI (`--db`, `--store`, `--agent-dir` apply), then the
built [`@chealt/harness-ui`](https://github.com/chealt/pi/blob/main/packages/harness-ui/README.md)
Node server pointed at it, and prints its URL. It needs Bun and the built UI
(`bun run build` in `packages/harness-ui`; `CHEALT_HARNESS_UI_ENTRY` points
at another `dist/server/entry.mjs`). Ctrl-C stops both.

`startLocalServer({ cwd, agentDir, port, token })` starts only the API and
returns `{ url, token, close }`.

## Interactive

With no prompt in a terminal, `chealt-harness` runs pi's own TUI
(`InteractiveMode` from `@earendil-works/pi-coding-agent`) on the durable
session from `openDurableRuntime`. It reuses pi's modules rather than a
copy, so it looks and behaves like `pi`, and a pi upgrade upgrades it. The
harness adds pi extensions:

- `harness-sync`: the sync state in the status bar (off, not signed in,
  syncing, synced or failed), with a link to the session in the web UI once
  synced, and `/sync`: `/sync on|off`, `/sync login|logout`, `/sync ui`.
  pi's own `/login` and `/logout` stay for model providers.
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

Once signed in, `openDurableHarness` pushes the session after every prompt
and resume and before closing, so every run has a snapshot in the cloud.
The server is `CHEALT_SYNC_URL`, the one `login` stored, or the deployed
harness-cloud (`DEFAULT_SYNC_URL`). Until the machine is signed in, nothing
is sent. On GitHub Actions the workflow's OIDC token signs in
(`permissions: id-token: write`), but only to a server set with
`CHEALT_SYNC_URL`. Sync failures are logged and never fail the run.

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
