# @chealt/harness-cloud

The cloud sync server for the [pi durable harness](../harness/README.md): a
Cloudflare Worker that receives sessions from
[`@chealt/harness-sync`](../harness-sync/README.md) and serves them to the
UI through the same read API as
[`@chealt/harness-server`](../harness-server/README.md).

- One Durable Object (`SessionObject`) per session, keeping the log in its
  SQLite storage. Pushes to one session are serialized by the object.
- A D1 database (`migrations/`) indexes sessions per owner for listing and
  search, and holds API tokens and device-code logins.

It is private: it is deployed, not published, at
<https://chealt-harness-cloud.chealt.workers.dev> (see [Deploy](#deploy)).

## API

The sync endpoints implement the protocol in
[`@chealt/harness-sync`](../harness-sync/README.md#protocol), the way
`createMemorySyncServer` does: replays are no-ops, a diverging entry is
`409 conflict` and a push past the end is `409 gap`.

| Request                                                                | Who                                    |
| ---------------------------------------------------------------------- | -------------------------------------- |
| `GET/POST /v1/sync/sessions/:id[/entries]`                             | an API token                           |
| `GET /sessions[?q=&limit=]`                                            | a token or a user cookie               |
| `GET /sessions/:id`                                                    | a token or a user cookie               |
| `GET /sessions/:id/events` (SSE)                                       | a token (`?token=`) or a cookie        |
| `POST /v1/auth/github-actions` `{token}`                               | a GitHub Actions OIDC token            |
| `POST /v1/auth/device`, `/v1/auth/device/token`                        | the CLI's device-code login            |
| `POST /v1/auth/handoff` `{code}`                                       | the UI, after a sign-in returned to it |
| `GET/POST /device`                                                     | a signed-in user approves a code       |
| `GET /auth/github/login`, `/auth/github/callback`, `POST /auth/logout` | GitHub OAuth                           |
| `GET /v1/tokens`, `DELETE /v1/tokens/:id`                              | a user lists and revokes their tokens  |

The read API is read-only: `GET /sessions/:id` answers like
`harness-server` (`id`, `cwd`, `config`, `running`, `needsResume`,
`entries`) plus `owner` and `metadata`, and the event stream sends every
entry with its sequence as the event id (resuming after `Last-Event-ID`),
then new entries live as pushes arrive. `running` is the session's synced
status (`active`). Other methods answer `405`.

## Auth and ownership

Every session belongs to an owner, and the Durable Object is named
`<owner>/<session id>`, so owners never share a log.

- **Users** sign in with GitHub OAuth and get an HMAC-signed cookie. Their
  owner is `github:<login>`. `ALLOWED_USERS` limits who may sign in.
- **CLI**: `chealt-harness-sync login` runs the device-code flow; a signed-in
  user approves the code at `/device` and the CLI gets a revocable API
  token. Tokens are stored hashed.
- **GitHub Actions** exchange the workflow's OIDC token (audience
  `OIDC_AUDIENCE`, verified against GitHub's JWKS) for a one-hour token,
  only for repositories in `ALLOWED_REPOSITORIES` (`owner/repo` or
  `owner/*`). Their sessions belong to `github:<repository owner>`;
  `ORG_MEMBERS` (`org:login` pairs) lets users read them.

## Configuration

Bindings and variables are in [`wrangler.jsonc`](wrangler.jsonc). Secrets:
`SESSION_SECRET` (signs cookies) and `GITHUB_CLIENT_SECRET` (with
`GITHUB_CLIENT_ID` from a GitHub OAuth app whose callback is
`<origin>/auth/github/callback`).

`UI_ORIGIN` is the [UI Worker](../harness-ui/README.md#cloudflare)'s
origin. A GitHub sign-in may return to a URL there (and nowhere else off
this origin), with a single-use code appended that expires in a minute. The
UI exchanges it through its service binding at `POST /v1/auth/handoff` for
`{ session, maxAge }`, the value of the session cookie, and sets that
cookie on its own origin. So both use the one OAuth app.

## Deploy

The `deploy` job of the package's
[workflow](../../.github/workflows/harness-cloud.yml) runs on pushes to
`main` that touch this package or its dependencies, and on demand, once its
checks pass. It applies the D1 migrations remotely, then runs
`wrangler deploy`. It needs:

- the `CLOUDFLARE_API_TOKEN` secret: a scoped API token with
  **Workers Scripts: Edit** and **D1: Edit** on the account;
- the `CLOUDFLARE_ACCOUNT_ID` repository variable.

The GitHub OAuth app's callback is
`https://chealt-harness-cloud.chealt.workers.dev/auth/github/callback`.
Secrets are set once by hand with `wrangler secret put` and survive deploys.

Workflows that sync read the server from the `CHEALT_SYNC_URL` repository
variable and sign in with GitHub OIDC (`id-token: write`). To sync locally:

```sh
CHEALT_SYNC_URL=https://chealt-harness-cloud.chealt.workers.dev \
  bunx chealt-harness-sync login
```

## Develop

```sh
printf 'SESSION_SECRET=dev\n' > .dev.vars
bun run dev   # applies the D1 migrations locally, then `wrangler dev`
bun run test
```

The tests run the handler under Bun against SQLite-backed fakes of the
Durable Object storage and D1, drive it with the `harness-sync` client, and
run the bundled Worker in workerd with Miniflare.
