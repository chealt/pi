# @chealt/harness-cloud

The cloud sync server for the [pi durable harness](../harness/README.md): a
Cloudflare Worker that receives sessions from
[`@chealt/harness-sync`](../harness-sync/README.md) and serves them to the
UI through the same read API as
[`@chealt/harness-server`](../harness-server/README.md).

- One Durable Object (`SessionObject`) per session, keeping the log in its
  SQLite storage. Pushes to one session are serialized by the object.
- One Durable Object (`AccountObject`) per owner, storing nothing: after
  indexing a push, the Worker sends it the session's list item (as
  `GET /sessions` returns it), and it fans that out to the owner's open
  streams as `session` events. `GET /sessions/events` merges the streams of
  every owner the reader may read.
- A D1 database (`migrations/`) indexes sessions per owner for listing and
  search, and holds API tokens and device-code logins.

It is private: it is deployed, not published, at
<https://chealt-harness-cloud.chealt.workers.dev> (see [Deploy](#deploy)).

## API

The sync endpoints implement the protocol in
[`@chealt/harness-sync`](../harness-sync/README.md#protocol), the way
`createMemorySyncServer` does: replays are no-ops, a diverging entry is
`409 conflict` and a push past the end is `409 gap`.

| Request                                                                                                                   | Who                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET/POST /v1/sync/sessions/:id[/entries]`                                                                                | an API token                                                                                                                                                                                       |
| `GET /sessions[?q=&limit=]`                                                                                               | a token or a user cookie                                                                                                                                                                           |
| `GET /sessions/:id`                                                                                                       | a token or a user cookie                                                                                                                                                                           |
| `GET /sessions/events` (SSE), also `/v1/…`                                                                                | a token (`?token=`) or a cookie; `session` events (list items) of every owner the reader may read, as harness-server's `GET /sessions/events`                                                      |
| `GET /sessions/:id/events` (SSE)                                                                                          | a token (`?token=`) or a cookie                                                                                                                                                                    |
| `POST /sessions/:id/dismiss`                                                                                              | a user cookie or a device token: see [Dismissing a question](#dismissing-a-question)                                                                                                               |
| `POST /v1/auth/device`, `/v1/auth/device/token`                                                                           | the CLI's device-code login; the token response carries `userId` (the username, the Signal address name and the prekey API's `:userId`) and a Signal `deviceId` (1-127, `409` when all are in use) |
| `POST /v1/auth/device/approve` `{userCode}`                                                                               | a signed-in user approves a code                                                                                                                                                                   |
| `POST /v1/accounts/email` `{email}`                                                                                       | the UI: send a confirmation link                                                                                                                                                                   |
| `POST /v1/accounts/register/options`, `.../verify`                                                                        | the UI: register, or add a passkey                                                                                                                                                                 |
| `POST /v1/accounts/login/options`, `.../verify`                                                                           | the UI: sign in with a passkey                                                                                                                                                                     |
| `GET /v1/accounts/me`                                                                                                     | a signed-in user                                                                                                                                                                                   |
| `GET /v1/tokens`, `DELETE /v1/tokens/:id`                                                                                 | a user lists and revokes their device tokens, each with its running sessions and whether it pushed in the last 5 minutes (`syncing`)                                                               |
| `PATCH /v1/tokens/:id`                                                                                                    | a signed-in user renames one of their device tokens (trimmed, fewer than 100 characters)                                                                                                           |
| `PUT /v1/prekeys/:userId/devices/:deviceId`                                                                               | the user publishes a device's prekey bundle (with `registrationId` and `kyberPrekey`), replacing the previous one                                                                                  |
| `GET /v1/prekeys/:userId/devices/:deviceId`                                                                               | the user: `{ deviceId, oneTimePrekeyIds }`, to top up one-time prekeys                                                                                                                             |
| `GET /v1/runners[?sessionId=]`, `POST /v1/runners`, `PATCH\|DELETE /v1/runners/:id`                                       | see [Runners and jobs](#runners-and-jobs)                                                                                                                                                          |
| `GET\|POST\|DELETE /v1/runners/github/connect`, `POST /v1/runners/github/callback`, `GET /v1/runners/github/repositories` | see [Connecting GitHub for runners](#connecting-github-for-runners)                                                                                                                                |
| `POST /v1/presence`                                                                                                       | a device's daemon: see [Device presence](#device-presence)                                                                                                                                         |
| `POST /v1/sessions/:id/continue` `{ runnerId, prompt? }`                                                                  | see [Runners and jobs](#runners-and-jobs)                                                                                                                                                          |
| `GET /v1/jobs[?sessionId=&runnerId=&state=]`, `GET /v1/jobs/:id`, `POST /v1/jobs/:id/claim\|heartbeat\|finish`            | see [Runners and jobs](#runners-and-jobs)                                                                                                                                                          |
| `GET /v1/issue-sources`, `PUT\|DELETE /v1/issue-sources/:source`, `GET /v1/issue-sources/credentials`                     | see [Issue trackers](#issue-trackers)                                                                                                                                                              |
| `GET\|POST /v1/issue-sources/github/connect`, `POST /v1/issue-sources/github/callback`                                    | see [Connecting GitHub](#connecting-github)                                                                                                                                                        |
| `GET /v1/prekeys/:userId`                                                                                                 | any signed-in user or device: one bundle per device, each consuming a one-time prekey                                                                                                              |

A signed-in user creates a sync token for a machine without a browser with
`POST /v1/tokens` `{ label }`, which returns the token once;
`GET /v1/tokens?kind=sync` lists them (the default lists devices). A sync
token pushes sessions but gets `403` from `/sessions`, `/v1/tokens`, the
prekey endpoints and reader-key writes. On `/v1/sync/sessions`, it can check
the status of and push only sessions it pushed itself: other session ids
answer `404`, and `GET .../entries` (resume) answers `403` even for its own,
so a sync token never reads session entries. A CI runner's own token can
pull and push its owner's sessions and claim, renew and finish its runner's
jobs; it gets `403` from `/v1/runners`, `/v1/tokens`, the prekey endpoints
and reader-key writes.

Apart from dismissing a question, the read API is read-only: `GET
/sessions/:id` answers like `harness-server` (`id`, `cwd`, `config`,
`running`, `needsResume`, `waitingForUser`, `entries`) plus `owner` and
`metadata`, and the event stream sends every entry with its sequence as the
event id (resuming after `Last-Event-ID`), then new entries live as pushes
arrive. `running` is true when the session's synced status is `active` and it
pushed in the last 30 minutes; a quiet or ended session is not running. The
list includes each session's first plaintext user prompt as `prompt` (omitted
while unknown or when the entries are end-to-end encrypted), which the UI
shows as the subtitle, and `tokenId`: the id (as in `GET /v1/tokens`) of the
token that last pushed it, so sessions can be told apart by device, or `null`
when unknown (a session pushed before devices were recorded). Other methods
answer `405`.

### Dismissing a question

`POST /sessions/:id/dismiss` stops showing a session as waiting for its
user's answer and answers `{ id, waitingForUser: false }`. D1 keeps the log's
length at that moment (`sessions.dismissed_sequence`), and the read API leaves
`waitingForUser` out of the session's metadata meanwhile. A pushed message
after it clears it, so a later question shows again; pushing the same
log again, or other entries, doesn't. End-to-end encrypted sessions are never
listed as waiting, as the server can't read their metadata.

## Runners and jobs

A session continues on a **runner**: a `device` (`config: { tokenId }`, one
of the user's device tokens), a `github` on-demand workflow (`config: {
repository: "owner/name", workflow, ref? }`, where `repository` has no `.`
or `..` segments and `workflow` is a `.yml` or `.yaml` filename, with a
fine-grained personal access token with Actions: Read and write as
`secret`, or `connection: "app"` for the
[GitHub connection](#connecting-github-for-runners)), a `bitbucket`
custom pipeline (`config: { workspace, repository, pipeline, ref? }`, with
a repository access token) or a self-hosted `cloudflare` Worker
([`harness-store-do`](../harness-store-do/README.md#run-as-a-runner),
`config: { url }`, an https URL without credentials, query or fragment,
with the Worker's `HARNESS_TOKEN` as `secret`). A signed-in user
adds one with `POST /v1/runners` `{ kind, label, config, secret? }`, or
with `connection: "app"` instead of `secret` for a `github` runner (with
`setup: true` to set up the repository, below), and
removes it with `DELETE /v1/runners/:id`; `PATCH /v1/runners/:id`
`{ secret }` replaces its provider token, or `{ connection: "app" }`
switches a `github` runner to the connection, keeping the runner's own API
token; the user and their devices list them with `GET /v1/runners`. The secret
is stored encrypted (AES-GCM, with
a key derived from `RUNNER_SECRET_KEY`, or `SESSION_SECRET`) and never
returned: runners answer `connection` (`"token"` or `"app"`), `hasSecret`,
`secretHint` (its last four
characters) and `secretExpiresAt` (when the provider says, as GitHub does),
and `available: false` with a `reason` when they can't run (a revoked runner
token, a provider token that expired or that the provider answered `401` to
on a dispatch, until it is replaced, a Worker that fails its health check
(`GET <url>/runner`, at most every 30 seconds), or see
[Device presence](#device-presence)). Signed-in devices may add, change and
remove runners too, so `chealt-harness runner` and the TUI's `/runner` can;
sync tokens can't.

The Worker checks a `github`, `bitbucket` or `cloudflare` token before
saving or replacing it on the runner (`400 token_refused` when the provider
can't see the workflow or repository, or the URL isn't a runner Worker that
takes the token: `GET <url>/runner` must answer
`{ runner: "chealt-harness" }`) and
starts their jobs itself ([`src/providers.js`](src/providers.js)):
GitHub's `workflow_dispatch` of the workflow with a `job_id` input,
Bitbucket's custom pipeline with a `CHEALT_JOB_ID` variable, on `ref` or
the repository's default branch, or `POST <url>/runner/jobs` `{ jobId,
sessionId }` to the Worker. Adding one also issues the runner its own
`runner` API token, answered once as `token` (with `tokenSecret`, where to
store it: the CI secret `CHEALT_SYNC_TOKEN`, or the Worker secret
`HARNESS_RUNNER_TOKEN`), except when setup stored it (below): it pulls and
pushes the owner's sessions and
claims, renews and finishes only its runner's jobs, and removing the
runner revokes it.
The templates are in harness-sync's
[`src/runner-templates.js`](../harness-sync/src/runner-templates.js); see the
harness-cli [README](../harness-cli/README.md#on-demand-runners).

`POST /v1/sessions/:id/continue` `{ runnerId, prompt? }` creates a **job**
for one of the user's sessions (`409 busy` while another job of the session
hasn't ended) and hands it to the runner kind's dispatcher
(`createCloudHandler`'s `dispatchers` option, `{ [kind]: ({ job, runner,
secret }) => Promise }`), which starts `chealt-harness continue --job <id>`
there. A kind without a dispatcher leaves the job `queued`, for the runner
to claim on its own; a dispatcher that throws fails the job. Code isn't
carried over, so the answer has a `warning` (`{ source, message }`, from
`uncommittedCodeWarning` in `@chealt/harness-sync`) when the session may
leave changes behind: `source: "git"` with `uncommitted`, the files its
last recorded git state hadn't committed, or, without a recorded git
state, `source: "transcript"` with `edits`, the file edits it made. `GET
/v1/runners?sessionId=<id>` has the same `warning` on each runner, before
continuing there. The device that pushed the session has its files, so it
has none.

A job is `queued`, `dispatched`, `claimed`, `running`, `done`, `failed` or
`expired`. The runner claims it with `POST /v1/jobs/:id/claim` (an API
token of the job's owner), which takes the session's **lease**: until it
ends, pushes to the session from any other token answer `409 leased`. The
claim answers the job with `heartbeatSeconds` (30); `POST
.../heartbeat` renews the lease for 90 seconds and marks the job
`running`, and `POST .../finish` `{ ok, error? }` ends it as `done` or
`failed` and releases the session. A lease that isn't renewed in time
expires: its job becomes `expired`, the session is released, and the
runner's next heartbeat or finish answers `409 lease_lost`.

### Connecting GitHub for runners

Instead of pasting a token for each `github` runner, a user connects GitHub
once (`src/runner-github.js`). This is a second GitHub App, apart from the
read-only one of the [issue trackers](#connecting-github): connecting issues
never grants write access.

- `GET /v1/runners/github/connect` answers `{ available, connected, lapsed,
  installUrl? }`.
- `POST /v1/runners/github/connect` answers `{ url }`, and
  `POST /v1/runners/github/callback` `{ code, state }` finishes it, like the
  issue trackers' routes.
- `DELETE /v1/runners/github/connect` disconnects it and revokes its token.
- `GET /v1/runners/github/repositories` answers `{ repositories }`: the
  `owner/name` of each repository that the app is installed on and the user can
  write to, without archived ones, the last pushed first. It answers `502` with
  the reason when GitHub does not list them.

Only a session cookie reaches these routes. A runner added with
`connection: "app"` has no `secret`: its jobs start with its owner's
connection, whose token is renewed when needed. `PATCH /v1/runners/:id`
`{ connection: "app" }` switches an existing runner, which keeps its own API
token. Without the connection, or once GitHub refuses it, such runners are
unavailable until the user connects again.

#### Setting up the repository

`POST /v1/runners` with `connection: "app"` and `setup: true` also sets up the
repository, as the user:

- It stores the runner's API token as the `CHEALT_SYNC_TOKEN` Actions secret.
  The answer then has `setup: { secretStored: true }` and no `token`. It never
  replaces an existing secret, because another runner or workflow may use it.
  When it can't store the token, the answer has the `token` and
  `setup: { secretStored: false, error }`.
- If the workflow isn't on the default branch, it opens a pull request that
  adds it, from the branch `chealt/add-<workflow name without .yml or .yaml>`.
  The runner has `pullRequest`, its URL, and is unavailable until GitHub lists
  the workflow. When it can't open one, it adds no runner (`400 setup_failed`).

The user still adds the API key of their model provider.

To set it up, once, [register a GitHub App](https://github.com/settings/apps/new)
that any account can install, like the one for
[issue trackers](#connecting-github) except for:

- **Callback URL**: `<UI_ORIGIN>/auth/github/runners/callback`
- **Setup URL**: `<UI_ORIGIN>/runners?connected=github`
- **Repository permissions**: Actions, Contents, Pull requests, Secrets and
  Workflows: Read and write, and Metadata: Read-only

People who installed the app before a permission was added must accept it on
GitHub. Until then, runners still start with Actions: Read and write, and only
the setup of the repository fails.

Then set `GITHUB_RUNNER_APP_CLIENT_ID` and `GITHUB_RUNNER_APP_SLUG` in
`wrangler.jsonc`, and a client secret of the app with `wrangler secret put
GITHUB_RUNNER_APP_CLIENT_SECRET`. Until all three are set, `available` is
`false` and GitHub runners only take a pasted token.

### Device presence

A device runner is available only while the device runs `chealt-harness
daemon`, which reports with its device token to `POST /v1/presence` `{
state?: "online" | "stopped", host?, repositories: [{ path, remote? }],
register? }` every 15 seconds (`heartbeatSeconds`). The first report of a
daemon that starts has `register: true`, which adds the device to the
runners (named after the device) unless it is one, so a device needs no
`POST /v1/runners`; one the user removes comes back when its daemon starts
again. The answer lists `jobs`: the queued
jobs of the device's runners, each with `cwd`, the device's clone of the
session's repository, for the daemon to run. A device runner answers
`lastSeenAt` and `host`, and is unavailable with a `reason` when:

- the device was signed out;
- it never reported ("The device isn't running chealt-harness daemon");
- its daemon reported `stopped` when it exited ("The device's daemon
  stopped");
- it hasn't reported for 45 seconds, asleep or unreachable ("The device is
  offline or asleep");
- with `GET /v1/runners?sessionId=<id>`, which answers availability for
  continuing that session, none of its repositories has the session's git
  remote (from its synced `git` metadata, compared as `host/path`) or, for
  a session without one, its directory ("The repository is not on this
  device").

`POST /v1/sessions/:id/continue` on an unavailable runner answers `409
unavailable` with the `reason`.

## Issue trackers

A signed-in user saves their issue trackers here for harness-ui's `/issues`
and dashboard: `PUT /v1/issue-sources/:source` `{ config, secret? }` for
`github` (`config: { repositories: "owner/name, …" }` without `.` or `..`
segments, a token that reads issues as `secret`), `linear` (`config: { team?,
project? }`, an API key) or `jira` (`config: { baseUrl, email, project?,
jql? }`, an API token). Without `secret`, the saved token stays. `GET
/v1/issue-sources` lists them with
`hasSecret`, never the token, and `DELETE /v1/issue-sources/:source`
disconnects one. Tokens are sealed like runner secrets (AES-GCM, keyed by
`RUNNER_SECRET_KEY`, or `SESSION_SECRET`, and bound to the user and
tracker). `GET /v1/issue-sources/credentials` answers them unsealed, for the
UI's server, which doesn't forward any `/v1/issue-sources` path from the
browser. Only a session cookie reaches these routes: API and device tokens
get `403`.

### Connecting GitHub

Instead of a pasted token, a user connects GitHub through a GitHub App
(`src/github-app.js`). Its token acts as the user, read-only, on the
repositories they picked on GitHub.

- `GET /v1/issue-sources/github/connect` answers `{ available, installUrl? }`:
  whether the app is configured, and where to change its repositories.
- `POST /v1/issue-sources/github/connect` answers `{ url }`, GitHub's
  authorization page. Its `state` works once, for ten minutes, and only for
  the user who asked.
- `POST /v1/issue-sources/github/callback` `{ code, state }` saves the
  connection. It answers `{ installUrl }` when the app isn't installed
  anywhere yet, for the user to go on and pick repositories.

The tracker is then listed with `connection: "app"` (a pasted one has
`"token"`). Reading the credentials renews an access token that is about to
expire; one request at a time does, as a refresh token works once. When
GitHub refuses it, the tracker is listed as `lapsed` and its credentials have
an `error` instead of a token, until the user connects again. Disconnecting
or pasting a token revokes the app's token at GitHub.

To set it up, once, [register a GitHub App](https://github.com/settings/apps/new)
that any account can install, with:

- **Callback URL**: `<UI_ORIGIN>/auth/github/callback`
- **Setup URL**: `<UI_ORIGIN>/settings?connected=github`, with **Redirect on
  update** on
- **Request user authorization (OAuth) during installation**: off, since it
  would disable the setup URL; the UI authorizes first
- **Expire user authorization tokens**: on
- **Webhook**: off
- **Repository permissions**, all read-only: Actions, Checks, Commit
  statuses, Contents, Issues, Metadata and Pull requests

Then set `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_SLUG` (the name in the app's
URL) in `wrangler.jsonc`, and a client secret of the app with
`wrangler secret put GITHUB_APP_CLIENT_SECRET`. Until all three are set,
`available` is `false` and the UI only takes a pasted token.

## Auth and ownership

Every session belongs to an owner, and the Durable Object is named
`<owner>/<session id>`, so owners never share a log.

- **People** register and sign in with WebAuthn passkeys on the
  [UI](../harness-ui/README.md#cloudflare), which relays the ceremonies here
  through its service binding (`src/accounts.js`). The relying party ID is
  `PASSKEY_RP_ID` when set (see [Configuration](#configuration)), otherwise
  `UI_ORIGIN`'s host. An account is a username, a confirmed email address and
  one or more passkeys, and its owner is `user:<username>`. Anyone may
  register: they first confirm an email address through a single-use link
  (valid 24 hours) sent from `EMAIL_FROM` through the `EMAIL` send_email
  binding (Cloudflare Email Service; the sender's domain must be onboarded
  to it). Without them, registering answers `501`. A finished ceremony
  answers the value of an HMAC-signed session cookie, which the UI sets on
  its own origin.
- **CLI**: `chealt-harness login` runs the device-code flow. Its
  verification URL is the UI's `/device`, where a signed-in user approves
  the code, and the CLI gets a revocable API token. Tokens are stored
  hashed.
- **Sync tokens**: a signed-in user creates one at `/tokens` for CI or
  another machine without a browser. It pushes sessions owned by that user
  but cannot pull their entries, use the read API or change the reader key.
- **CI** (GitHub Actions, Bitbucket Pipelines) signs in with a
  `CHEALT_SYNC_TOKEN` secret: a sync token from the UI's `/tokens` to push
  sessions only, or an on-demand runner's own token from `POST /v1/runners`
  to also pull and finish that runner's jobs. Its sessions belong to the
  token's owner. There is no OIDC exchange. Sessions that GitHub Actions
  synced before belong to `github:<repository owner>`; `ORG_MEMBERS`
  (`org:username` pairs) lets users read them.

## Configuration

Bindings and variables are in [`wrangler.jsonc`](wrangler.jsonc). The
Worker's one required secret is `SESSION_SECRET`, which signs session cookies and,
unless the optional `RUNNER_SECRET_KEY` secret is set, encrypts runners'
provider tokens and issue tracker tokens. `GITHUB_APP_CLIENT_ID`,
`GITHUB_APP_SLUG` and the `GITHUB_APP_CLIENT_SECRET` secret are the GitHub
App of [Connecting GitHub](#connecting-github), and their
`GITHUB_RUNNER_APP_` counterparts that of
[Connecting GitHub for runners](#connecting-github-for-runners).
`UI_ORIGIN` is the UI Worker's origin,
`https://app.harness.chealt.com`: people sign in there, and CLI logins
are approved there. Passkeys belong to `PASSKEY_RP_ID`, the UI's first
host (`chealt-harness-ui.chealt.workers.dev`), so that passkeys made before
the move keep working: that host serves `/.well-known/webauthn`, listing
`UI_ORIGIN` as a related origin (supported by Chrome, Edge and Safari, not
yet Firefox), and both origins may sign in. Without `PASSKEY_RP_ID`,
passkeys belong to `UI_ORIGIN`'s host.

## Deploy

The `deploy` job of the package's
[workflow](../../.github/workflows/harness-cloud.yml) runs on pushes to
`main` that touch this package or its dependencies, and on demand, once its
checks pass. It applies the D1 migrations remotely, then runs
`wrangler deploy`. It needs:

- the `CLOUDFLARE_API_TOKEN` secret: a scoped API token with
  **Workers Scripts: Edit** and **D1: Edit** on the account;
- the `CLOUDFLARE_ACCOUNT_ID` repository variable.

`SESSION_SECRET` is set once by hand with `wrangler secret put` and
survives deploys.

Workflows that sync sign in with a `CHEALT_SYNC_TOKEN` secret (a sync
token from the UI's `/tokens`). They read the server from the
`CHEALT_SYNC_URL` repository variable, else use the deployed
harness-cloud. To sync locally:

```sh
bunx chealt-harness login
```

The login prints a URL on the UI; open it in a browser, sign in with your
passkey, and approve the code.

## Develop

```sh
printf 'SESSION_SECRET=dev\n' > .dev.vars
bun run dev   # applies the D1 migrations locally, then `wrangler dev`
bun run test
```

The tests run the handler under Bun against SQLite-backed fakes of the
Durable Object storage and D1, drive it with the `harness-sync` client, and
run the bundled Worker in workerd with Miniflare.
