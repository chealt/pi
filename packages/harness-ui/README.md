# @chealt/harness-ui

The UI for the [pi durable harness](../harness/README.md): an Astro app
that renders sessions on the server from the
[harness server API](../harness-server/README.md), with the components and
custom elements from [`@chealt/harness-ui-components`](../harness-ui-components/README.md).
It is private and not published: it runs under Bun, or is deployed as the
`chealt-harness-ui` Worker at <https://app.harness.chealt.com>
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

| Variable               | Default                          | Does                                                                         |
| ---------------------- | -------------------------------- | ---------------------------------------------------------------------------- |
| `HARNESS_URL`          | `http://127.0.0.1:4317`          | The harness server                                                           |
| `HARNESS_TOKEN`        |                                  | The server's token (`CHEALT_HARNESS_TOKEN` there)                            |
| `GITHUB_TOKEN`         |                                  | GitHub token for the read-only issues on `/` and `/issues`, and PRs on `/`   |
| `GITHUB_REPOSITORY`    |                                  | Comma-separated `owner/repo` lists whose open issues and PRs to show         |
| `GITHUB_API_URL`       | `https://api.github.com`         | Override for tests or GitHub Enterprise                                      |
| `LINEAR_API_KEY`       |                                  | Linear personal API key for the read-only issues on `/` and `/issues`        |
| `LINEAR_TEAM`          |                                  | Optional Linear team key or id filter                                        |
| `LINEAR_PROJECT`       |                                  | Optional Linear project id or name filter                                    |
| `LINEAR_API_URL`       | `https://api.linear.app/graphql` | Override for tests or a compatible GraphQL endpoint                          |
| `JIRA_BASE_URL`        |                                  | Jira site base URL, e.g. `https://site.atlassian.net`                        |
| `JIRA_EMAIL`           |                                  | Jira account email for Basic auth                                            |
| `JIRA_API_TOKEN`       |                                  | Jira API token for the read-only issues on `/` and `/issues`                 |
| `JIRA_JQL`             |                                  | Optional JQL filter for the issues                                           |
| `JIRA_PROJECT`         |                                  | Optional Jira project key filter (combined with `JIRA_JQL`)                  |
| `BITBUCKET_EMAIL`      |                                  | Atlassian account email of the Bitbucket token, for Basic auth               |
| `BITBUCKET_API_TOKEN`  |                                  | Bitbucket API token for the PRs and default-branch CI on `/`                 |
| `BITBUCKET_REPOSITORY` |                                  | Optional comma-separated `workspace/repo` list whose open PRs and CI to show |
| `BITBUCKET_API_URL`    | `https://api.bitbucket.org/2.0`  | Override for tests                                                           |

The issue-source variables are server-only: tokens are sent only to their
tracker and never rendered into the page. A source is shown when it is
configured; with no source configured `/` shows a setup card, and `/issues`
(which has no Bitbucket issues) and `/pulls` show it too when none of the
sources they use is configured: `IssueSourcesSetup.astro` lists each tracker's
variables and links to
[the setup docs](https://harness.chealt.com/docs/issue-sources),
and, on the Worker, to the settings. Where the user can connect GitHub with
one click (below), its tile has the **Connect GitHub** button instead.
Issues and pull requests recorded by synced sessions still show on `/`,
`/issues` and `/pulls` without any tracker configured, labeled by their
source and identifier, and don't duplicate a configured source's own item.
Those without a link are left out.

With harness-cloud, a signed-in user saves their own trackers on
`/settings` (Issue trackers: a form per tracker with its settings and
token). harness-cloud keeps them, the token encrypted
(`/v1/issue-sources`, see its README), and never answers the token to the
browser: the UI's server reads it (`savedIssueSources` in
`src/lib/issue-config.js`), and the `/api` proxy refuses every
`/v1/issue-sources` path. Where harness-cloud has a GitHub App
(its README: Connecting GitHub), GitHub has a **Connect GitHub** button
instead, with the token form as the fallback: the user authorizes on GitHub,
`/auth/github/callback` finishes the connection, and GitHub's own picker
chooses the repositories. The ten most relevant are loaded per page: those
the harness worked in, then the most recently pushed
(`src/lib/github-scope.js`). A tracker the user saved replaces the
environment's settings for it; the others keep the environment's. Bitbucket
is configured by the environment only. The
configuration lists below name those server variables.

The dashboard treats the user as whoever each source's token belongs to:
GitHub's `GET /user` (`login`), Linear's `viewer` (`id`), Jira's
`GET /rest/api/3/myself` (`accountId`) and Bitbucket's `GET /user` (`uuid`),
asked once per dashboard render. Issues
carry `assignees` and `author` as those ids, so "Assigned to you" matches the right
person in each source and later the review buckets. A source that can't tell
shows a notice, and its issues count as nobody's.

Build-time env:

| Variable                   | Default | Does                                                        |
| -------------------------- | ------- | ----------------------------------------------------------- |
| `HARNESS_UI_ADAPTER`       | `node`  | `node` or `cloudflare`                                      |
| `HARNESS_UI_ALLOWED_HOSTS` |         | More host names the Node server answers as, comma-separated |

Form posts are checked against the request's origin; the Node server
trusts the `Host` header only for `localhost`, `127.0.0.1` and
`HARNESS_UI_ALLOWED_HOSTS`.

## How it works

- `/` is the home page dashboard (`Dashboard.astro` with `dashboard()` from
  harness-ui-components): what needs the user's attention, then their
  issues and pull requests, each bucket in the order to work on them, with
  an empty state when it has nothing. It reads the configured issue sources
  on the server; one failing source shows its error while the others still
  render, and with no source configured it offers to connect an issue tracker.
  CI follows (#463). Sessions are started from the TUI or
  CI; the UI doesn't start them.
- The dashboard updates without a reload (`src/scripts/live-dashboard.js`):
  it fetches `/partials/dashboard`, the same dashboard rendered on the
  server without the layout (so the sources' tokens stay there), and swaps
  it in. It does so when a session starts, finishes or starts waiting for
  the user (the session change stream that keeps the session lists live,
  a burst of changes refreshing once), every 60 seconds while the tab is
  visible for what changes outside the harness (checks, reviews, CI,
  issues), and as soon as the tab is visible again. Polling pauses while
  the tab is hidden.
- The dashboard's Issues section (`src/lib/dashboard.js`, shared with
  `/issues?bucket=…`) also includes the issues recorded in session artifacts
  and artifact events (from what the harness worked on, below), even when no
  source is configured. It asks each configured source, as the user its token
  belongs to (see below), for:
  - **GitHub:** the open issues of `GITHUB_REPOSITORY` and of the repos the
    user works in (from the sessions, see below), up to 10 repos, plus the
    open issues assigned to the user in any repo (`GET /issues?filter=assigned`),
    and the issues sessions recorded that are still open (up to 500, one
    GraphQL request, `src/lib/github-work-issues.js`);
  - **Linear:** the open issues (not completed or canceled) in `LINEAR_TEAM`
    and `LINEAR_PROJECT`, assigned to the user, or that the harness worked on;
  - **Jira:** `statusCategory != Done` issues in `JIRA_JQL` and `JIRA_PROJECT`
    (assigned or not), assigned to `currentUser()`, or whose key the harness
    created or commented on (the Jira work item keys of the sessions'
    artifacts). With neither `JIRA_JQL` nor `JIRA_PROJECT`, only the user's
    and the harness's issues.
- The Issues section ranks them into four buckets, each issue in its highest
  one only: **In progress** (a harness session worked on it and hasn't
  finished), **For your review**, **Assigned to you** and **Unassigned**. An
  issue is for the user's review when an open PR that requests their review
  closes it ("Closes #n", "Fixes owner/repo#n" or "Resolves #n" in the PR
  body, found with GitHub's `review-requested:<login>` search), or when it is
  assigned to them and in a review state: a Linear `started` state or a Jira
  "In Progress" status category whose name contains "review" (e.g. "In
  Review", "Code Review"). Each issue links to its tracker and to the sessions
  that worked on it. A bucket shows its 10 most recently updated issues and
  links to `/issues?bucket=<id>` (`in-progress`, `review`, `assigned`,
  `unassigned`) for all of them.
- The dashboard's pull requests include the PRs recorded in session artifacts
  and artifact events (under "Your open PRs" unless a source supplies more
  detail), even without a GitHub token. One that its source was asked about and
  did not find is left out. Configured GitHub PRs
  (`src/lib/github-prs.js`) come from one GraphQL request per dashboard render
  with the GitHub token (the
  user's saved one, else `GITHUB_TOKEN`; GitHub Enterprise's `/api/graphql`
  when `GITHUB_API_URL` ends in `/api/v3`): the user's open PRs
  (`author:<login>`), the open PRs requesting their review
  (`review-requested:<login>`), the open PRs in `GITHUB_REPOSITORY` and the
  repos the user works in (up to 10), and the PRs the harness's sessions
  created or touched (up to 500). Of the last it only asks the state, so that
  PRs merged outside a session don't show as open; one that no search returns
  shows without checks. Each other PR's head commit gives its `checks`:
  the `statusCheckRollup` of its check runs and commit statuses, reduced to
  `failing`, `pending`, `passing` or `none`. It waits on a manual step when a
  workflow run for it is `waiting`, needs approval (`action_required`, e.g. a
  first-time contributor's) or has a pending deployment review. Its review
  state is GitHub's `reviewDecision`: approved, changes requested, review
  required, or none when the repo requires no review. A failing PR source
  doesn't hide the issues.
- The dashboard's Bitbucket Cloud pull requests (`src/lib/bitbucket.js`) are
  the user's open PRs in the workspaces of `BITBUCKET_REPOSITORY` and of the
  Bitbucket repos the user works in (up to 10 repos), the open PRs in those
  repos (up to 200 each), and the PRs the harness's sessions created or
  touched (up to 20). Bitbucket can't search across repos, so a PR to review
  in any other repo doesn't show. A PR is for the user's review until they
  approve it or request changes. `checks` are the build statuses of its head
  commit: `failing` with a failed or stopped build, else `pending` with one in
  progress, else `passing`. Its review state is changes requested when anyone
  requested them, else approved with any approval, else review required when
  it has reviewers. PRs never show as waiting for a manual step.
- Bitbucket takes one REST request per workspace, two or more per repo and
  one for each PR the user wrote or reviews, on every dashboard render, and
  limits requests per hour. The token needs the scopes `read:user:bitbucket`,
  `read:repository:bitbucket`, `read:pullrequest:bitbucket` and
  `read:pipeline:bitbucket`. A repo in `BITBUCKET_REPOSITORY` that it can't
  read shows an error; one known only from the sessions is skipped.
- The Pull requests section ranks them into four buckets: **Your PRs with
  failing checks**, **Your open PRs**, **For your review** and **Waiting for
  a manual step**. Each PR shows its checks state, review state and repo,
  and links to the PR and to the sessions that worked on it. A bucket shows
  its 10 most recently updated PRs and links to `/pulls?bucket=<id>`
  (`failing`, `open`, `review`, `manual`) for all of them.
- The default branches' GitHub CI (`src/lib/github-ci.js`) comes from one more
  GitHub GraphQL request per dashboard render, for `GITHUB_REPOSITORY` and the
  repos the user works in (up to 10): the check suites of the default
  branch's last 10 commits give each workflow's latest completed run. A
  branch is failing when the latest completed run of any workflow failed
  (failure, timed out or startup failure); it has been failing since that
  workflow's first failed run in a row.
- Bitbucket's CI is the last 50 pipelines on each repo's main branch: it is
  failing when the latest completed run of any pipeline (its branch, default
  or custom pipelines) failed or errored, with the same rule for since when.
- The Needs attention section lists, in this order, the failing default
  branches, the user's PRs with failing checks (since their head commit, or
  on Bitbucket since the first failing build)
  and the sessions waiting for the user's answer. Each item links to its
  latest failing run, PR or session and says how long it has been in that
  state ("Failing for 3 hours"). With nothing to list it says "Nothing
  needs your attention."; a failing CI request shows its error above the
  dashboard.
- What the harness worked on comes from the most recent 500 sessions
  (`src/lib/harness-work.js`): each session's `origin.repo` and the
  repositories of its artifacts are the repos the user works in, and the
  issues and PRs its artifacts and artifact events name are matched to the
  sources' issues by source and identifier (`owner/repo#n`, a Jira or
  Linear key). A session hasn't finished an open issue while it is running,
  interrupted or waiting for the user, or until it merged or closed it.
- `/sessions` lists every session (up to harness-cloud's 500) and filters
  them by text (first prompt, id, directory, repository), status, source
  (`metadata.origin.runtime`: local, github-actions,
  bitbucket-pipelines, …), repository and, on
  the Worker, device. The filters are query parameters of a GET form, so
  they work without JavaScript and links keep them; the list and its filter
  options and counts follow new sessions live, keeping the selected filter,
  submitted or not, even when it has no matches. Each session shows its
  tokens in, tokens out and cost when its metadata has `usage`. A session
  whose last reply asks its user something is "Waiting for you"
  (`metadata.waitingForUser`, from the synced metadata or the local harness
  server's list), and the dashboard lists it under Needs attention, until
  the user answers or presses Dismiss on its page, or another session
  replaces it. A later question shows again.
- `/sessions/running` lists only the sessions running right now, following
  new sessions live with the status filter fixed to `running`, and links to
  all sessions.
- `/sessions/:id` renders the whole session on the server: the session's
  status in the page header; the transcript, where replies are formatted
  Markdown with highlighted code (user text stays plain) and tool calls open
  to their arguments and result, tagged with the artifacts they produced,
  with tokens in/out and cost on each message and turn; and, beside it, the
  session's token use and cost, artifacts and tools used, then the tools as
  a compact list with descriptions on demand (above it and collapsed to its
  label on narrow screens), plus the model and thinking pickers in the
  composer and whether the last run needs resuming, so a reload or a link
  needs no client fetch. An end-to-end encrypted session's artifacts, token
  use and tools used are decrypted in the browser after render and shown
  then. The tools used and token use cards follow the log as calls and
  replies arrive.
- Prompting, aborting, resuming, dismissing its question and changing the
  config are form posts to the page, so they work before JavaScript loads.
  Once it loads, `connectSession` from `@chealt/harness-ui-components/live`
  sends prompting, aborting and config changes through the API instead and
  follows the session's event stream from the last rendered entry.
- `/runners` lists where a session can continue: the user's
  devices, GitHub Actions and Bitbucket Pipelines runners and hosted
  Cloudflare Workers, from harness-cloud's `GET /v1/runners`. Each shows its
  kind and target, when a device's daemon was last seen, and Available or
  Disabled with harness-cloud's reason (`src/lib/runners.js`). Form posts
  add a hosted Cloudflare runner (Worker URL and token), a GitHub Actions
  workflow or a Bitbucket custom pipeline (`POST /v1/runners`), replace a
  runner's access token (`PATCH /v1/runners/:id`; the page only shows its
  last four characters and, when known, its expiry), and remove any runner
  (`DELETE /v1/runners/:id`). The GitHub and Bitbucket forms show the
  workflow or pipeline to commit (`runnerTemplate` in harness-sync), with a
  Copy button, and an added runner's template uses its own workflow or
  pipeline name; harness-cloud's refusals show in an alert, and an added
  runner's own API token is shown once with the `tokenSecret` to store it
  as, unless setup stored it. Where harness-cloud has a GitHub App for
  runners, "Connect GitHub" (back through `/auth/github/runners/callback`)
  lets GitHub runners be added without a token, and existing ones switch to
  it. The GitHub form then has a
  list of the connected repositories (`GET /v1/runners/github/repositories`),
  or a text field when GitHub gives none. With "Set up the repository",
  harness-cloud stores the runner's token as a secret and opens a pull request
  with the workflow, which the page links to. Devices add themselves with
  `chealt-harness daemon`. The page links to
  [the setup docs](https://harness.chealt.com/docs/runners). The list
  follows presence and availability live (`src/scripts/live-runners.js`):
  harness-cloud has no runner change stream, so it asks for the page again
  (`/runners?live`, which does not ask GitHub for the repositories) every 10
  seconds while it's visible and when it shows again, and swaps in
  the runners whose rendering changed (not one holding the focus; details
  the user opened stay open). A harness
  without harness-cloud has no runners API, and the page says so.
- On a session's page, a split Continue button (`src/components/ContinueControl.astro`)
  continues it through harness-cloud (`POST /v1/sessions/:id/continue`). The
  main button continues on the session's origin: the device runner of the
  device that pushed it, or the GitHub, Bitbucket or Cloudflare runner of
  its CI origin (`originRunner`). "Continue elsewhere" picks any runner,
  grouped by kind, with unavailable ones disabled and their reason, and
  warns about uncommitted code that won't be carried over (an estimate when
  the session has no recorded git state). Both post the prompt's form, so a
  typed prompt is the job's. Below it is the latest
  continuation; while that job is open, the session holds its lease, and
  the buttons wait for it to end. The control follows runner availability
  and the job's state live, from `/sessions/:id/continue`
  (`live-runners.js`). Without harness-cloud it isn't shown.
- `/settings` holds the interface language (saved in the `harness-lang`
  cookie and rendered as `<html lang>`; English is the only language so far),
  the color theme (System, Light or Dark) and, with harness-cloud, the
  Issue trackers forms (see Configuration). The side nav links here on every
  build.
- The browser reaches the harness through `/api/*`, which proxies to
  `HARNESS_URL` and adds the token, so the token never leaves the server.
- Every page has the side nav, with live counts of the running sessions and
  the ones waiting for you (`/sessions?status=waiting`), filled in by
  `live-sessions.js`. It collapses to icons, and opens over the page on small
  screens.
- `/pulls` lists the user's pull requests by the home page's PR buckets; with
  `?bucket=<id>`, only that bucket's.
- `/issues` lists read-only issues from every configured source, normalized
  into one view model and ordered by update time: GitHub REST issues (open,
  across `GITHUB_REPOSITORY`), Linear GraphQL issues (optionally filtered by
  team and project) and Jira REST issues (optionally filtered by JQL and
  project), plus the issues recorded in sessions' artifacts that no item
  already has. GitHub is asked which of those are still open, and the closed
  ones are left out; the ones from Linear and Jira show as the session
  recorded them. Each item links to its tracker and shows its source, state,
  assignee, project/team and labels. A source that fails shows its own error
  while the other sources still render; an empty list and an unconfigured
  page have their own messages. With `?bucket=<id>` it lists every issue of
  that home page bucket instead.

The app keeps only the home dashboard's composition of its own
(`src/components/HomeDashboard.astro`, shared by `/` and `/partials/dashboard`);
anything reusable belongs in `@chealt/harness-ui-components`.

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
- People sign in with passkeys (WebAuthn). The passkeys' relying party host
  is `chealt-harness-ui.chealt.workers.dev`, which serves
  `/.well-known/webauthn` listing `https://app.harness.chealt.com` as a
  related origin so they work there too. `/login`, `/register` and
  `/account` run the ceremonies in the browser
  (`src/scripts/passkey.js`), and `/auth/passkey/*` relays them to
  harness-cloud, which verifies them and keeps the accounts. A finished
  ceremony sets the `chealt_session` cookie (`HttpOnly`); the page only
  learns the username. Anyone may register at `/register`: they enter
  an email address, harness-cloud mails a single-use link to confirm it
  (`/register?verify=`), and that link leads to choosing a username and
  creating a passkey.
- `/device` approves a terminal login: `chealt-harness login` prints
  its URL and code, and the signed-in user approves it.
- `/devices` lists the signed-in user's terminal logins, highlighting the
  ones running sessions and the ones that synced in the last five minutes,
  and lets the user rename them.
- `/tokens` lists the signed-in user's sync tokens, creates one for CI or
  another machine without a browser (shown once, for `CHEALT_SYNC_TOKEN`),
  and revokes them.
- Pages and the `/api/*` proxy forward the session cookie, and only it, so
  each user reads their own sessions. A page harness-cloud answers `401`
  sends the user to `/login` and back. `POST /auth/logout` signs out.
- harness-cloud's read API only reads sessions and dismisses their
  questions: the UI shows sessions and follows them live, dismissing a
  waiting session works, and prompting a session answers `405`.

Without the binding (the Node build against `harness-server`) there are no
accounts: those pages answer `404`.

## Scripts

- `dev`, `build`, `build:cloudflare`, `preview`
- `check`: `astro check`
- `deploy`: deploys the Cloudflare build (`cf deploy --prebuilt`)
- `test`: builds for Cloudflare and Node, runs a smoke test that renders
  sessions and posts forms against a harness server with a fake model, and
  runs the Worker in workerd against a fake harness-cloud binding.
- `test:e2e`: the Playwright specs, with axe checks and `@ui` screenshots
  (see [End-to-end tests](#end-to-end-tests)).
- `lint`, `format`, `format:check`

## End-to-end tests

`bun run test:e2e` runs the Playwright specs in `test/e2e/` (set up like
[chealt/ev-maps](https://github.com/chealt/ev-maps)' app). The
[config](playwright.config.js) starts a fixture harness
(`test/e2e/harness.js`: an in-memory store, a fake model and one session,
seeded at a fixed time), builds the app with the Node adapter and serves it
with `astro preview`. The fixture answers harness-cloud's API (`/v1/...`)
with a real harness-cloud in process (`test/e2e/cloud.js`: in-memory
SQLite, a fake passkey and a fixed clock). A user signs up there and logs
in her devices with the device code, and their daemons report presence,
so the runners' availability and reasons are harness-cloud's own. Install
the browser once with `bunx playwright install chromium`.

Specs import `test` and `expect` from `test/e2e/test.js`, which extends
Playwright's:

- At the end of each passing test, axe checks the page against WCAG 2.1 A
  and AA, and the test fails on any violation.
- Tests tagged `@ui` attach screenshots of the moments that show a control
  (`captureUi(page, testInfo, "the dialog open")`, or the page as the test
  left it), in the light and dark color schemes.
- With `VISUAL_COMPARE` set, each moment is also matched against main's
  screenshot in `visual-baseline/` (gitignored) with `toHaveScreenshot`. A
  difference doesn't fail the test: it's a `visual-change` annotation with
  the expected, actual and diff images. `--update-snapshots=all` makes the
  screenshots the baselines.

### Visual baselines in CI

The `E2E harness-ui` job in
[`harness-ui.yml`](../../.github/workflows/harness-ui.yml) runs the suite on
every pull request and push. On `main`, it runs with `VISUAL_COMPARE=1` and
`--update-snapshots=all`, so the `@ui` screenshots become the baselines, and
[`scripts/visual-baseline.js upload`](scripts/visual-baseline.js) puts them in
R2 with CI's reports (after ev-maps' `report-storage.js`,
[`scripts/report-storage.js`](scripts/report-storage.js)):
`reports/ui-baseline/{sha}/*.png`, the commit's screenshots, then
`reports/ui-baseline/{sha}/complete` (their count) once all are there. The
`expire-reports` rule below deletes them after 14 days; a pull request on an
older `main` commit then takes them itself.

It needs:

- The R2 bucket `chealt-harness-ui-visual-baseline`
  (`bunx wrangler r2 bucket create chealt-harness-ui-visual-baseline`),
  with a lifecycle rule that deletes everything under `reports/` (the
  Playwright reports and the baselines) after 14 days, as GitHub does the
  report artifacts: `bunx wrangler r2 bucket lifecycle add
  chealt-harness-ui-visual-baseline expire-reports reports/
  --expire-days 14`.
- An R2 API token with Object Read & Write on that bucket: its access key
  as the repository secrets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`.
  The script uses R2's S3 API, which a bucket-scoped token can use, unlike
  Cloudflare's REST API.
- The account ID, as the repository variable `CLOUDFLARE_ACCOUNT_ID`
  (already set for the deploy).

A pull request from this repository compares its screenshots with `main`'s
(after ev-maps' `docs/CI.md`, "Visual review"):

- The `main` commit it's compared with is the one it's tested on: the first
  parent of the merge commit CI checks out, never `main`'s last run, which
  may be older or newer, and would then show `main`'s own changes as the pull
  request's.
- [`scripts/visual-baseline.js download {sha}`](scripts/visual-baseline.js)
  downloads that commit's screenshots into `visual-baseline/` (the config's
  `snapshotPathTemplate`) once its `complete` marker is there. A commit
  that changed nothing in the workflow's `harness_ui` filter skipped the
  tests and uploaded none, so it walks back the first parents with the
  same files to the nearest one that has them. Changelogs and package
  versions don't count as changes: release commits skip CI, so they never
  have baselines.
- Otherwise, e.g. while that commit's run is still going, or when a newer
  push replaced it, the job checks the commit out in a `git worktree` and
  takes its `@ui` screenshots itself (`--update-snapshots=all`). If they
  all fail there and take none, the job fails: `main` is broken.
- The tests run with `VISUAL_COMPARE=1` and `--update-snapshots=none`. A
  screenshot that differs, or that `main` doesn't have, doesn't fail its
  test: `captureUi` marks it with a `visual-change` annotation, with the
  expected, actual and diff images attached.
- After the tests, the job uploads the HTML report as the
  `harness-ui-playwright-report` artifact and publishes it (below). Once PR
  review is done without pushing a new commit (a push gets its own checks and
  review first), it dispatches the
  `Visual review` workflow (`.github/workflows/visual-review.yml`, #538) for
  the reviewed commit. That workflow downloads the commit's HTML report and
  [`scripts/visual-review.js`](scripts/visual-review.js) reads its tests
  ([`scripts/html-report.js`](scripts/html-report.js)) to set the **Visual
  review** commit status: green when nothing changed, pending (linking to
  the run where the changes are approved) when something did. It also
  comments the changes on the pull request, each linked to its test in the
  report, `main`'s screenshot and the pull request's side by side with the
  diff. It copies the images into the report's `ui/` folder,
  `reports/{run}-{attempt}/ui/`, which the Worker serves to everyone, so
  the comment shows them as long as the report is kept (14 days). A later
  run without changes updates the comment to say so.
- To approve intended changes, the workflow's **AI visual approval** job
  runs the durable harness with
  [`scripts/visual-approval.js`](scripts/visual-approval.js) and
  [`.github/visual-approval.md`](../../.github/visual-approval.md): it looks
  at main's, the pull request's and the diff screenshots together with the
  pull request and its diff, and only approves clearly intentional changes,
  setting **Visual review** green ("N visual changes approved by
  chealt-harness"). Anything unclear, unrelated or regressive stays pending
  for a person. A reviewer of the `harness-ui-visual-review` environment
  approves the `Visual review` workflow run's **Visual approval** job
  (**Review deployments**) to turn it green. That job
  runs only when screenshots changed, waits for the environment's required
  reviewer, then sets **Visual review** green ("N visual changes approved
  by <reviewer>"). Until then, **Visual review** is pending and links to
  the run. The comment's **Review and approve the visual changes** link
  starts at the run; the **Link visual approval** job points it at the
  waiting job. A new commit runs its checks and PR review first, then a new
  visual comparison cancels an older waiting approval, so changes are
  approved only once, after PR review. After the merge, the `main` run
  takes the screenshots again and uploads them as the new baselines, so the
  approved changes become the reference for later pull requests.
- When no harness-ui files changed, the `Visual review` workflow sets
  **Visual review** green ("nothing to compare") after PR review. Pull
  requests from forks get no secrets, so they aren't compared.

### Playwright report in CI

Every run that tests harness-ui uploads the e2e job's HTML report, also when
tests failed, as the `harness-ui-playwright-report` artifact (a zip, kept 14
days). On `main`, on a dispatched run and on a
pull request from this repository, [`scripts/publish-test-report.js`](scripts/publish-test-report.js) also
uploads it to the same bucket under `reports/{run}-{attempt}/` and sets the
**Playwright report** commit status, linking to
`https://app.harness.chealt.com/reports/{run}-{attempt}/`
(after ev-maps' `publish-test-report.js`). The Worker serves it there from
its `REPORTS` R2 binding, to signed-in users only, except the visual
review's images in `ui/`
([`src/pages/reports/[...path].js`](src/pages/reports/[...path].js)); the
Node build has no bucket and answers 404.

Don't assert looks in a spec (no `toHaveScreenshot`, computed styles or
layout): test behavior, and let the `@ui` screenshots show how it looks.
