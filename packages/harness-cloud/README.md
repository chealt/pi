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

| Request                                            | Who                                                                                                                                                                                                |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET/POST /v1/sync/sessions/:id[/entries]`         | an API token                                                                                                                                                                                       |
| `GET /sessions[?q=&limit=]`                        | a token or a user cookie                                                                                                                                                                           |
| `GET /sessions/:id`                                | a token or a user cookie                                                                                                                                                                           |
| `GET /sessions/events` (SSE), also `/v1/…`         | a token (`?token=`) or a cookie; `session` events (list items) of every owner the reader may read, as harness-server's `GET /sessions/events`                                                      |
| `GET /sessions/:id/events` (SSE)                   | a token (`?token=`) or a cookie                                                                                                                                                                    |
| `POST /v1/auth/github-actions` `{token}`           | a GitHub Actions OIDC token                                                                                                                                                                        |
| `POST /v1/auth/bitbucket-pipelines` `{token}`      | a Bitbucket Pipelines OIDC token                                                                                                                                                                   |
| `POST /v1/auth/device`, `/v1/auth/device/token`    | the CLI's device-code login; the token response carries `userId` (the username, the Signal address name and the prekey API's `:userId`) and a Signal `deviceId` (1-127, `409` when all are in use) |
| `POST /v1/auth/device/approve` `{userCode}`        | a signed-in user approves a code                                                                                                                                                                   |
| `POST /v1/accounts/email` `{email}`                | the UI: send a confirmation link                                                                                                                                                                   |
| `POST /v1/accounts/register/options`, `.../verify` | the UI: register, or add a passkey                                                                                                                                                                 |
| `POST /v1/accounts/login/options`, `.../verify`    | the UI: sign in with a passkey                                                                                                                                                                     |
| `GET /v1/accounts/me`                              | a signed-in user                                                                                                                                                                                   |
| `GET /v1/tokens`, `DELETE /v1/tokens/:id`          | a user lists and revokes their device tokens, each with its running sessions and whether it pushed in the last 5 minutes (`syncing`)                                                               |
| `PATCH /v1/tokens/:id`                             | a signed-in user renames one of their device tokens (trimmed, fewer than 100 characters)                                                                                                           |
| `PUT /v1/prekeys/:userId/devices/:deviceId`        | the user publishes a device's prekey bundle (with `registrationId` and `kyberPrekey`), replacing the previous one                                                                                  |
| `GET /v1/prekeys/:userId/devices/:deviceId`        | the user: `{ deviceId, oneTimePrekeyIds }`, to top up one-time prekeys                                                                                                                             |
| `GET /v1/prekeys/:userId`                          | any signed-in caller: one bundle per device, each consuming a one-time prekey                                                                                                                      |

A signed-in user creates a sync token for a machine without a browser with
`POST /v1/tokens` `{ label }`, which returns the token once;
`GET /v1/tokens?kind=sync` lists them (the default lists devices). A sync
token pushes sessions but gets `403` from `/sessions`, `/v1/tokens`, the
prekey endpoints and reader-key writes. On `/v1/sync/sessions`, it can check
the status of and push only sessions it pushed itself: other session ids
answer `404`, and `GET .../entries` (resume) answers `403` even for its own,
so a sync token never reads session entries.

The read API is read-only: `GET /sessions/:id` answers like
`harness-server` (`id`, `cwd`, `config`, `running`, `needsResume`,
`entries`) plus `owner` and `metadata`, and the event stream sends every
entry with its sequence as the event id (resuming after `Last-Event-ID`),
then new entries live as pushes arrive. `running` is true when the session's
synced status is `active` and it pushed in the last 30 minutes; a quiet or
ended session is not running. The list includes each session's first
plaintext user prompt as `prompt` (omitted while unknown or when the
entries are end-to-end encrypted), which the UI shows as the
subtitle, and `tokenId`: the id (as in `GET /v1/tokens`) of the token that
last pushed it, so sessions can be told apart by device, or `null` when
unknown (a session pushed before devices were recorded). Other methods answer `405`.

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
- **GitHub Actions** exchange the workflow's OIDC token (audience
  `OIDC_AUDIENCE`, verified against GitHub's JWKS) for a one-hour token,
  only for repositories in `ALLOWED_REPOSITORIES` (`owner/repo` or
  `owner/*`). Their sessions belong to `github:<repository owner>`;
  `ORG_MEMBERS` (`org:username` pairs) lets users read them. When a
  workflow provides a `CHEALT_SYNC_TOKEN` secret (a sync token from the
  UI's `/tokens`) instead, it takes precedence, and its sessions belong
  to that user.
- **Bitbucket Pipelines** exchange the step's OIDC token at
  `POST /v1/auth/bitbucket-pipelines` for a one-hour token. The server
  verifies the token's issuer (per workspace at
  `https://api.bitbucket.org/2.0/workspaces/<workspace>/pipelines-config/identity/oidc`,
  overridable with `BITBUCKET_OIDC_ISSUER`), JWKS (discovery or
  `BITBUCKET_OIDC_JWKS_URL`) and audience (`BITBUCKET_OIDC_AUDIENCE`,
  falling back to `OIDC_AUDIENCE`), then checks the workspace/repository
  against `BITBUCKET_ALLOWED_REPOSITORIES` (`workspace/repo` or
  `workspace/*`, falling back to `ALLOWED_REPOSITORIES`). Bitbucket's OIDC
  tokens identify the repository by UUID (`repositoryUuid`), not its slug,
  and the workspace slug comes from the issuer; so match the repository as
  `workspace/<repository_uuid>` (or `workspace/*`). Their sessions belong to
  `bitbucket:<workspace>` unless `BITBUCKET_REPOSITORY_OWNERS` maps them
  (`workspace/<repository_uuid>[@workspace_uuid]=owner`, falling back to
  `REPOSITORY_OWNERS`; the pin is the `workspaceUuid` claim). Origin metadata
  records `runtime: "bitbucket-pipelines"`, `repo`, `runId`, and `host`. A
  `CHEALT_SYNC_TOKEN` variable or secret takes precedence and signs in as
  that token's owner.

## Configuration

Bindings and variables are in [`wrangler.jsonc`](wrangler.jsonc). The
Worker's one secret is `SESSION_SECRET`, which signs session cookies.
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
token from the UI's `/tokens`), or with GitHub OIDC (`id-token: write`)
when it is unset. Bitbucket Pipelines do the same with the step's OIDC
token (`BITBUCKET_STEP_OIDC_TOKEN`) and `POST /v1/auth/bitbucket-pipelines`;
enable `oidc` on the step with the server's audience as an entry in
`oidc.audiences` (for example `chealt-harness-sync`).
They read the server from the `CHEALT_SYNC_URL` repository variable; the
OIDC fallback needs it, while the token alone uses the deployed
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
