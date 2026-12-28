# @chealt/harness-site

The marketing site for the [pi durable harness](../harness/README.md), at
<https://harness.chealt.com>. It says what the harness is and what it does,
shows how to install it, and links to the app,
[harness-ui](../harness-ui/README.md), at <https://app.harness.chealt.com>.

It is a static [Astro](https://astro.build) site. Its only client-side
JavaScript is small and optional: the copy buttons of code blocks
(`Terminal.astro`) and the tabs of the docs (`Tabs.astro`); without it the
buttons stay hidden and every tab's panel shows. `astro build` writes it
to `dist/`, which the `chealt-harness-site` Worker serves as static
assets, with no Worker script ([`wrangler.jsonc`](wrangler.jsonc)).
Unknown paths get `404.html`.

## Layout

- [`src/pages/`](src/pages): the home page, the 404 page and the docs
  under `docs/`: [`/docs/issue-sources`](src/pages/docs/issue-sources.astro)
  explains how to connect GitHub, Linear and Jira issues and GitHub and
  Bitbucket pull requests to the app (keep it in step with harness-ui's
  issue-source variables). The app's setup card
  links there. [`/docs/runners`](src/pages/docs/runners.astro) explains how
  to continue a session on another runner and set each kind up (keep it in
  step with the harness-cli, harness-store-do and
  [`actions/continue`](../../actions/continue/README.md) READMEs); the
  app's Runners page links there. Docs pages use `DocsLayout.astro`: a
  breadcrumb, the page's heading and intro, and an "On this page" list with
  links to the other docs pages (its `PAGES`), sticky on wide screens, beside
  the content.
- [`src/components/`](src/components): one Astro component per section,
  each with its co-located CSS. `Layout.astro` holds the `<head>` (title,
  description, canonical URL, Open Graph and Twitter cards, favicon).
- [`public/`](public): copied as is: the favicon, the social card image
  (`og.png`, 1200×630), `robots.txt` and `sitemap.xml`.

The styles build on the tokens, base rules and utilities in
[`harness-ui-components`' `global.css`](../harness-ui-components/src/components/global.css),
so the site and the app share their colors and type, in light and dark mode
(it follows the system setting). `Layout.css` adds the site's own sizes and
shared classes. CSS follows [the CSS guidelines](../../docs/CSS_GUIDELINES.md).

The feature copy comes from the package READMEs and
[`docs/architecture.md`](../../docs/architecture.md); update it when they
change.

## Run it locally

```sh
bun run --cwd packages/harness-site dev     # Astro dev server
bun run --cwd packages/harness-site build   # writes dist/
bun run --cwd packages/harness-site preview # serves dist/ with wrangler dev
```

`bun run lint`, `bun run check` (`astro check`) and `bun run format:check`
run in CI.

## Deploy

[`harness-site.yml`](../../.github/workflows/harness-site.yml) checks
formatting, lints, type checks and builds the site on every pull request
that changes it. On pushes to `main`, its `deploy` job builds the site and
runs `wrangler deploy`. The route in [`wrangler.jsonc`](wrangler.jsonc) is
a Custom Domain: Cloudflare creates `harness.chealt.com` and its DNS record
on deploy, as long as the `chealt.com` zone is on the same account and the
API token may edit it.
