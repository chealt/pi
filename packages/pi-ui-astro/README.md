# @chealt/pi-ui-astro

The UI for the [pi durable harness](../harness/README.md): an Astro app
that renders sessions on the server from the
[harness server API](../harness-server/README.md), with the components and
custom elements from [`@chealt/pi-ui-components`](../pi-ui-components/README.md).
It is private and not published.

## Run it locally

Start a harness server, then the app:

```sh
bun run --cwd packages/harness-server start   # http://127.0.0.1:4317
bun run --cwd packages/pi-ui-astro dev        # http://localhost:4321
```

For a production build with the Node adapter, which runs under Bun:

```sh
bun run --cwd packages/pi-ui-astro build
HARNESS_URL=http://127.0.0.1:4317 bun packages/pi-ui-astro/dist/server/entry.mjs
```

`HOST` and `PORT` set where it listens (`localhost:4321` by default).

## Configuration

Runtime env, read on the server only:

| Variable        | Default                 | Does                                              |
| --------------- | ----------------------- | ------------------------------------------------- |
| `HARNESS_URL`   | `http://127.0.0.1:4317` | The harness server                                |
| `HARNESS_TOKEN` |                         | The server's token (`CHEALT_HARNESS_TOKEN` there) |

Build-time env:

| Variable              | Default | Does                                                        |
| --------------------- | ------- | ----------------------------------------------------------- |
| `PI_UI_ADAPTER`       | `node`  | `node` or `cloudflare`                                      |
| `PI_UI_ALLOWED_HOSTS` |         | More host names the Node server answers as, comma-separated |

Form posts are checked against the request's origin; the Node server
trusts the `Host` header only for `localhost`, `127.0.0.1` and
`PI_UI_ALLOWED_HOSTS`.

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

`bun run build:cloudflare` builds a Worker with `@astrojs/cloudflare` into
`.cloudflare/output`. Set `HARNESS_URL` (harness-cloud) and `HARNESS_TOKEN`
as the Worker's variables and secrets. Deploying is part of #22.

## Scripts

- `dev`, `build`, `build:cloudflare`, `preview`
- `check`: `astro check`
- `test`: builds with the Node adapter and runs a smoke test that renders
  sessions and posts forms against a harness server with a fake model.
- `lint`, `format`, `format:check`
