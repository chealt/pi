# @chealt/harness-site

The marketing site for the [pi durable harness](../harness/README.md) and
its app, at <https://harness.chealt.com>. For now it is a placeholder page
in [`public/`](public), served by the `chealt-harness-site` Worker with
static assets only. The app, [harness-ui](../harness-ui/README.md), is at
<https://app.harness.chealt.com>.

## Run it locally

```sh
bun run --cwd packages/harness-site dev
```

## Deploy

The `deploy` job of [`harness-site.yml`](../../.github/workflows/harness-site.yml)
runs `wrangler deploy` on pushes to `main` that change the package. The
route in [`wrangler.jsonc`](wrangler.jsonc) is a Custom Domain: Cloudflare
creates `harness.chealt.com` and its DNS record on deploy, as long as the
`chealt.com` zone is on the same account and the API token may edit it.
