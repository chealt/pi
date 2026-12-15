# @chealt/harness-ui

The UI for the [pi durable harness](../harness/README.md): an Astro app
that renders sessions on the server from the
[harness server API](../harness-server/README.md), with the components and
custom elements from [`@chealt/harness-ui-components`](../harness-ui-components/README.md).
It is private and not published: it runs under Bun, or is deployed as the
`chealt-harness-ui` Worker at <https://chealt-harness-ui.chealt.workers.dev>
in front of [harness-cloud](../harness-cloud/README.md) (see
[Cloudflare](#cloudflare)).

## Run it locally

Start a harness server, then the app:

```sh
bun run --cwd packages/harness-server start   # http://127.0.0.1:4317
bun run --cwd packages/harness-ui dev        # http://localhost:4321
```

For a production build with the Node adapter, which runs under Bun:

```sh
bun run --cwd packages/harness-ui build
HARNESS_URL=http://127.0.0.1:4317 bun packages/harness-ui/dist/server/entry.mjs
```

`HOST` and `PORT` set where it listens (`localhost:4321` by default).

## Configuration

Runtime env, read on the server only:

| Variable        | Default                 | Does                                              |
| --------------- | ----------------------- | ------------------------------------------------- |
| `HARNESS_URL`   | `http://127.0.0.1:4317` | The harness server                                |
| `HARNESS_TOKEN` |                         | The server's token (`CHEALT_HARNESS_TOKEN` there) |

Build-time env:

| Variable                   | Default | Does                                                        |
| -------------------------- | ------- | ----------------------------------------------------------- |
| `HARNESS_UI_ADAPTER`       | `node`  | `node` or `cloudflare`                                      |
| `HARNESS_UI_ALLOWED_HOSTS` |         | More host names the Node server answers as, comma-separated |

Form posts are checked against the request's origin; the Node server
trusts the `Host` header only for `localhost`, `127.0.0.1` and
`HARNESS_UI_ALLOWED_HOSTS`.

## How it works

- `/` lists the sessions and starts a new one, with a model, thinking
  level, tools and an optional first prompt.
- `/sessions/:id` renders the whole session on the server: the transcript,
  tool calls, config and whether the last run needs resuming, so a reload
  or a link needs no client fetch.
- Prompting, aborting, resuming and changing the config are form posts to
  the page, so they work before JavaScript loads. Once it loads,
  `connectSession` from `@chealt/harness-ui-components/live` sends them through
  the API instead and follows the session's event stream from the last
  rendered entry.
- The browser reaches the harness through `/api/*`, which proxies to
  `HARNESS_URL` and adds the token, so the token never leaves the server.

The app has no components of its own; anything reusable belongs in
`@chealt/harness-ui-components`.

## Cloudflare

`bun run build:cloudflare` builds the Worker described in
[`cloudflare.config.ts`](cloudflare.config.ts) with `@astrojs/cloudflare`
into `.cloudflare/output`, and `bun run deploy` deploys that build with
`cf deploy --prebuilt`. The `deploy` job of the package's
[workflow](../../.github/workflows/harness-ui.yml) does both on pushes to
`main` that touch the app or its dependencies, once its checks pass, with
the `CLOUDFLARE_API_TOKEN` secret and `CLOUDFLARE_ACCOUNT_ID` variable
harness-cloud deploys with.

On the Worker:

- Server requests go to harness-cloud through the `HARNESS` service
  binding, not over the public internet. `HARNESS_URL` is only the base of
  their URLs. There is no `HARNESS_TOKEN`.
- People sign in with passkeys (WebAuthn) on the UI's own origin, the
  relying party. `/login`, `/register` and `/account` run the ceremonies in
  the browser (`src/scripts/passkey.js`), and `/auth/passkey/*` relays them
  to harness-cloud, which verifies them and keeps the accounts. A finished
  ceremony sets the `chealt_session` cookie (`HttpOnly`); the page only
  learns the username. Anyone may register at `/register`: they enter
  an email address, harness-cloud mails a single-use link to confirm it
  (`/register?verify=`), and that link leads to choosing a username and
  creating a passkey.
- `/device` approves a terminal login: `chealt-harness login` prints
  its URL and code, and the signed-in user approves it.
- Pages and the `/api/*` proxy forward the session cookie, and only it, so
  each user reads their own sessions. A page harness-cloud answers `401`
  sends the user to `/login` and back. `POST /auth/logout` signs out.
- harness-cloud's read API is read-only: the UI shows sessions and follows
  them live, and starting or prompting a session answers `405`.

Without the binding (the Node build against `harness-server`) there are no
accounts: those pages answer `404`.

## Scripts

- `dev`, `build`, `build:cloudflare`, `preview`
- `check`: `astro check`
- `deploy`: deploys the Cloudflare build (`cf deploy --prebuilt`)
- `test`: builds for Cloudflare and Node, runs a smoke test that renders
  sessions and posts forms against a harness server with a fake model, and
  runs the Worker in workerd against a fake harness-cloud binding.
- `test:visual`: Playwright screenshots of the sessions list and a session
  (see [Visual tests](#visual-tests)).
- `lint`, `format`, `format:check`

## Visual tests

`bun run test:visual` runs the Playwright suite in `test/visual/`. Its
[config](playwright.config.ts) starts a fixture harness
(`test/visual/fixture-server.js`: an in-memory store, a fake model and one
seeded session), builds the app with the Node adapter and serves it with
`astro preview`. The pages are shot in Chromium at 1280×800, in the light
theme, with animations off; the session's start time is masked.

Install the browser once with `bunx playwright install chromium`.
Snapshots go to `test/visual/__snapshots__/`, which git ignores: baselines
will come from main's CI run. Until then, create local ones with
`bun run test:visual --update-snapshots`.
