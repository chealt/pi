# @chealt/harness-ui

The UI for the [pi durable harness](../harness/README.md): an Astro app
that renders sessions on the server from the
[harness server API](../harness-server/README.md), with the components and
custom elements from [`@chealt/pi-ui-components`](../pi-ui-components/README.md).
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
  `connectSession` from `@chealt/pi-ui-components/live` sends them through
  the API instead and follows the session's event stream from the last
  rendered entry.
- The browser reaches the harness through `/api/*`, which proxies to
  `HARNESS_URL` and adds the token, so the token never leaves the server.

The app has no components of its own; anything reusable belongs in
`@chealt/pi-ui-components`.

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
- Users sign in with harness-cloud's GitHub OAuth app. `/auth/login` sends
  them to harness-cloud's sign-in, which returns to `/auth/handoff` here
  with a single-use code. The UI exchanges the code for the session through
  the binding (`POST /v1/auth/handoff`) and keeps it in a `chealt_session`
  cookie on its own origin. `POST /auth/logout` drops it.
- Pages and the `/api/*` proxy forward that cookie, and only it, so each
  user reads their own sessions. A page harness-cloud answers `401` sends
  the user to sign in and back.
- harness-cloud's read API is read-only: the UI shows sessions and follows
  them live, and starting or prompting a session answers `405`.

harness-cloud only returns sign-ins to its `UI_ORIGIN`
(see its [configuration](../harness-cloud/README.md#configuration)).

## Scripts

- `dev`, `build`, `build:cloudflare`, `preview`
- `check`: `astro check`
- `deploy`: deploys the Cloudflare build (`cf deploy --prebuilt`)
- `test`: builds for Cloudflare and Node, runs a smoke test that renders
  sessions and posts forms against a harness server with a fake model, and
  runs the Worker in workerd against a fake harness-cloud binding.
- `lint`, `format`, `format:check`
