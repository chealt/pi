# Architecture and roadmap

The goal is a durable harness built on pi that runs locally on macOS, in
GitHub Actions and on Cloudflare, syncs its durable sessions to a server on
Cloudflare, and has a UI that runs locally and on Cloudflare.

## Packages

| Package                    | Runs on                        | Role                                                                            | Issue |
| -------------------------- | ------------------------------ | ------------------------------------------------------------------------------- | ----- |
| `@chealt/harness-store`    | Bun, Node                      | `SessionStore` interface, SQLite and JSONL stores                               | #16   |
| `@chealt/harness-core`     | Bun, Node, Workers             | `DurableSessionManager`, repair, `openDurableHarness`; no runtime-specific APIs | #16   |
| `@chealt/harness-cli`      | Bun, Node                      | `chealt-harness` CLI and activity log                                           | #16   |
| `@chealt/harness`          | Bun, Node                      | Published umbrella package; re-exports the above                                | #16   |
| `@chealt/harness-server`   | Bun, Workers                   | HTTP + SSE API as a `fetch(Request) => Response` handler                        | #18   |
| `@chealt/harness-sync`     | Bun, Node, Workers             | Pushes and pulls sessions to and from the cloud                                 | #23   |
| `@chealt/harness-cloud`    | Cloudflare                     | Sync server: auth, one Durable Object per session, read API                     | #24   |
| `@chealt/harness-store-do` | Cloudflare                     | `SessionStore` on Durable Object SQLite, for running the harness on Cloudflare  | #25   |
| `@chealt/pi-ui-components` | Browser, SSR                   | Web components with server render functions, plus an API client                 | #19   |
| `@chealt/pi-ui-astro`      | Bun (Node adapter), Cloudflare | Astro SSR app built on the components                                           | #21   |

## Principles

- **Durable first.** Every entry is committed to the local store before the
  agent continues. Sync never blocks the agent loop and never replaces local
  durability.
- **Runtime-agnostic core.** `harness-core`, `harness-server` and
  `harness-sync` use only `fetch` and injected stores, so the same code runs
  under Bun, Node and Workers.
- **Configurable per session.** Model, thinking level and tools come from
  options or a config file, are persisted with the session, and can change
  between turns (#17).
- **One API.** The local `harness-server` and `harness-cloud` expose the same
  session API, so the UI works against either.
- **Modular UI.** Reusable pieces live in `pi-ui-components`; the Astro app
  composes them and renders on the server.

## Sync

Sessions are append-only logs of entries with a per-session sequence number.
`harness-sync` asks the cloud for the last acknowledged sequence and pushes
the rest in batches; replays are no-ops, and an interrupted sync resumes on
the next run. Each session records its origin (`local`, `github-actions`,
`cloudflare`). A session can be pulled from the cloud into a local store and
resumed elsewhere.

Authentication:

- macOS: device-code login (`chealt-harness-sync login`), token stored in
  the agent directory.
- GitHub Actions: the workflow's OIDC token is exchanged for a short-lived
  sync token; allowed repositories are configured on the server.
- Cloudflare: service binding.
- UI users: GitHub OAuth (or Cloudflare Access).

## Order of work

1. #16 Split the harness into runtime-agnostic packages.
2. #17 Configurable model, thinking level and tools.
3. #18 Harness server.
4. #23 Sync protocol and client.
5. #24 Cloud sync server.
6. #25 Run the harness on Cloudflare.
7. #19 UI components, then #21 the Astro app (can run alongside 3–6).
8. #22 CI, publishing and Cloudflare deploys.
