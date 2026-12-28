# @chealt/harness-ui-components

Astro components and custom elements for the pi durable harness UI.
Astro renders all the HTML; the custom elements, in plain JavaScript with
no framework, add behaviour to that markup and never render HTML
themselves.

## Install

```sh
npm install @chealt/harness-ui-components
```

## Components

Import them by path, e.g. `@chealt/harness-ui-components/SessionList.astro`.
Each renders its custom element with the markup inside, and a `<script>`
that registers the element.

| Component              | Props                                                                                                              | Element                | Events                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------- | ---------------------------------- |
| `SessionList.astro`    | `sessions: [{ id, title, timestamp, detail, status, usage }]`, `selected`, `basePath`, `limit`, `empty`, `details` | `<pi-session-list>`    | `pi-select-session` `{ id }`       |
| `Transcript.astro`     | `messages: [{ role, blocks, usage }]`, `streaming`                                                                 | `<pi-transcript>`      |                                    |
| `ToolCall.astro`       | `id`, `name`, `arguments`, `status`, `result`, `error`, `startedAt`, `endedAt`, `events`                           | `<pi-tool-call>`       |                                    |
| `PromptInput.astro`    | `running`, `disabled`, `placeholder`, `action`, `formId`, `value`                                                  | `<pi-prompt-input>`    | `pi-prompt` `{ text }`, `pi-abort` |
| `ModelPicker.astro`    | `models` (`GET /models`), `value`, `disabled`, `hideLabel`                                                         | `<pi-model-picker>`    | `pi-config-change` `{ model }`     |
| `ThinkingPicker.astro` | `levels`, `value`, `disabled`, `hideLabel`                                                                         | `<pi-thinking-picker>` | `pi-config-change` `{ thinking }`  |
| `ToolPicker.astro`     | `tools` (`GET /tools`), `value`, `disabled`                                                                        | `<pi-tool-picker>`     | `pi-config-change` `{ tools }`     |

A session with `usage` (its token use and cost, see `usageOf`; harness-ui
takes it from the session's metadata) shows it in the row's use column, and
a `timestamp` shows its age there.

With a `basePath`, each session in `SessionList` is a link to `basePath` +
its id, so the list navigates without JavaScript. With an `action`,
`PromptInput`'s form posts there (`intent` `prompt` or `abort`, and `text`)
until the element takes over. A button elsewhere on the page with
`form={formId}` always posts it, with its own `name` and `value`.

A session `status` is `running`, `waiting`, `finished` or `interrupted`. A
transcript block is `{ type: "text", text }`, `{ type: "thinking", text }` (collapsible)
or `{ type: "tool", …ToolCall props }`. A tool call `status` is `pending`,
`done` or `error`, and `startedAt`/`endedAt` (ms) are when it ran, when
known. A tool call with an id renders with `id="tool-<toolCallId>"`
(see `toolCallAnchor`), so `#tool-<toolCallId>` links to it. A tool call's
`events` are the artifact event tags it produced, e.g. "PR #42 created"
(see `artifactEventTag`), shown as chips under the call.

The form controls have no custom element; attributes pass through to the
element they render:

- `Form.astro`: a `<form>`, its fields the content.
- `Button.astro`: a `<button>`, `type="submit"` unless given another type
  (submit buttons are filled with the accent, others outlined).
- `TextField.astro`: `label` above an `<input>`; `hideLabel` keeps it only
  for assistive technology, `class` goes on the `<label>`, every other
  attribute on the `<input>`.
- `Select.astro`: `label` above a `<select>` whose `<option>`s are the
  content; `hideLabel` keeps it only for assistive technology, `class` goes
  on the `<label>`, every other attribute on the `<select>`.
- `Radio.astro`: an `<input type="radio">` labelled by its content; `class`
  goes on the `<label>`, every other attribute on the `<input>`.

`IssueList.astro` takes `issues` (the shared issue view model:
`{ id, source, sourceLabel, identifier, title, url, state, stateType,
assignee, labels, detail, updatedAt, sessions }`) and `empty`: it lists
issues as rows linking to the tracker, with a state-coloured icon, the
identifier, source and state labels, any assignee, team/project and tags,
and its age. It leaves out a detail the identifier already names (a GitHub
repo). It has no custom element.

`PullRequestList.astro` takes `prs` (the dashboard PR view model:
`{ id, identifier, title, url, source, sourceLabel, fromSessions, draft,
 checks, review, waitingOnManualStep, updatedAt, sessions }`) and `empty`: it
lists pull requests as rows linking to the PR, with a checks-coloured icon,
the identifier (which names the repo), the source label for a PR found only
in session data, checks and review labels when there are some, any draft or
manual-step label, and links to the sessions that worked on it. It has no
custom element.

`IssueList` and `PullRequestList` are built from `ItemList.astro` (`class`,
`count` and `empty`: the list with its empty text, `ItemRow`s in its slot)
and `ItemRow.astro` (`title`, `url`, `updatedAt` and `sessions`: a row with
its `icon` slot, the title link, its age (`shortAge`), and a line with its
`meta` slot and links to the sessions that worked on it). Use them for
another list of rows. `BucketList.astro` (`kind`, `buckets`, `limit`, `href`
and `level`) shows a dashboard section's buckets. Rows and headings are
`.inset` and reach their container's edges.

`EmptyState.astro` takes an `icon` and a `title` for a page or list with
nothing to show, and what to do about it as its content; `SessionList` shows
one, with its `empty` slot as that content.

A submit button is filled with the accent; `class="secondary"` outlines one
that isn't the page's main action.

`Icon.astro` takes a `name` and draws a line icon in its text's size and
color.

`IssueSourcesSetup.astro` is the card the home, issues and pull requests
pages show when no tracker is connected: what connecting one gives, then a
tile per tracker (GitHub, Linear and Jira) with its logo, a "Not connected"
status, a "Set up" link to its section of the setup docs on
harness.chealt.com and, behind a disclosure, the server variables it needs.
With `settingsHref`, for an app whose users save their own trackers, it links
there first. With `connectGithubAction`, where GitHub connects with one
click, GitHub's tile has a **Connect GitHub** button instead of the link and
variables; its form posts `intent=connect-github` there. It has no custom
element.

`TrackerLogo.astro` takes `tracker` (`"github"`, `"linear"`, `"jira"` or `"bitbucket"`):
the tracker's logo as a decorative `.glyph` in the text color. The setup
card and harness-site's docs use it.

`Dashboard.astro` takes `model`, `dashboard()`'s result (see
[Dashboard](#dashboard)), and optionally `limit` (how many items a bucket
shows), `issuesHref` and `prsHref` (the pages listing a whole bucket, given
`?bucket=<id>`): "Needs attention" as a card per item in its kind's color,
with an icon, the item's link over the whole card, the failing workflows for
a branch and how long it has been in its state ("Failing for 3 hours", from
`durationSince`), or "Nothing needs your attention." when there are none,
then the Issues and Pull requests sections side by side where there's room,
with a "View all" link and each bucket a heading with its count over an
`IssueList` or `PullRequestList` with the bucket's empty text. It has no
custom element.

`SessionArtifacts.astro` takes `artifacts` (`{ commits, issues, prs }` from
a session's metadata), `repo` (`owner/name`) and `host` (`github.com` by
default, or `bitbucket.org`), so full commit SHAs and `#n` references link
to their repository (an artifact's own `repo`/`host` takes precedence over
the session's; unknown hosts get no link): it lists them as links, grouped
by kind, and renders nothing when there are none. Jira work items are
labelled by their key, with or without a link. With `events` (the
session's artifact events, from its synced metadata or, when they're
missing, its `session_artifact_events` entries), each artifact also links
to every tool call that touched it in the transcript, labelled with what
it did (e.g. "created", "commented"), in log order. It has no custom element.

`ToolsUsed.astro` takes `toolCalls` (`[{ name, toolCallId, startedAt?,
endedAt? }]` from a session's metadata, in log order) and, when they're
missing or untimed, `entries` (the session's entries): it shows one row per
tool, each call a bar on the session's tool time (the time a tool was
running), as wide as the call ran and linked to its `#tool-<toolCallId>`
anchor; the other tools' calls leave gaps. It renders nothing when there
are none, and has no custom element.

`SessionUsage.astro` takes `usage` (a session's, see `sessionUsage`): a card
with its tokens in (with the cached share), tokens out and cost. It renders
nothing without any, and has no custom element.

`Message.astro` shows a message's `usage` under it, on one line ("12k in ·
456 out · $0.04", in full in its `title`): an assistant message's own, a
user message's the sum of its turn.

An assistant's text is untrusted Markdown, rendered by `markdown.js` on the
server and as it streams: raw HTML is escaped, links only go to http(s),
mailto or relative URLs, images stay links, headings start at `h3`, and code
in a known language is highlighted. A user's text shows as it is.

`PromptInput.astro` has an `options` slot beside its buttons, for pickers
with `hideLabel`, whose choices then name themselves ("Thinking: low").

`SideLayout.astro` puts its content beside a side panel: whatever goes in
the `aside` slot (named by `label`) sits above the content while the layout
is narrow, collapsed to its label once its script runs (opening it works
until the layout changes between the two), and, once the layout itself is
`--side-layout-min-inline-size` (`69.5rem`) wide (a container query, so
the nav beside the page counts), in a sticky `--aside-inline-size`
(`20rem`) column beside it, scrolling on its own when it's taller than the
screen. An empty panel takes no room. It has no custom element either.

```astro
---
import SessionList from "@chealt/harness-ui-components/SessionList.astro";
const sessions = await client.listSessions();
---
<SessionList sessions={sessions} />
```

## Live updates

The elements update the server-rendered markup in place. New content is
cloned from `<template>`s that the Astro components render inside the
element, so even streamed content comes from Astro markup:

- `<pi-transcript>`: `addMessage(role)`, `appendText(delta)` (an
  assistant's as Markdown), `appendThinking(delta)`,
  `addToolCall({ id, name, arguments })`, `toolCall(id)`,
  `setStreaming(streaming)`, `addUsage(usage)`, which adds a usage to the
  last message and its turn (the last user message), and `usage`, the sum of
  its assistant messages'.
- `<pi-tool-call>`: `setCall({ id, name, arguments })`, `setResult(result)`,
  `setError(error)` and `addEvents(tags)`, which adds artifact event tags
  (`{ label, href? }`, see `artifactEventTag`) without repeating any.
- `<pi-session-list>`: `addSession({ id, title, timestamp, detail, status,
  usage })`, `setStatus(id, status)`, `sync(sessions)` (which also updates each
  session's usage) and `select(id)`.
- `<pi-prompt-input>`: `running` and `disabled`.
- Pickers: `value`.

While the transcript's "Follow output" checkbox is checked (by default) and
once the element runs, it scrolls the page to the bottom as the transcript
grows; scrolling up unchecks it.

The element classes are exported from `@chealt/harness-ui-components/elements`.
Elements never fetch; wire them to the client below.

## Styles

Each component imports its own co-located CSS and the shared
[`global.css`](https://github.com/chealt/pi/blob/main/packages/harness-ui-components/src/components/global.css), which holds the design tokens
(`--color-text`, `--color-accent`, `--spacing-sm`, `--radius`, …). Colors
use `light-dark()`, so they follow the system theme; `data-theme="light"`
or `data-theme="dark"` on `<html>` forces one.

The type scale is dense, for an app: `--font-size-md`, a page's text, is
14px. A page meant for reading sets the `--font-size-*` and `--line-height`
tokens larger on `:root`, as harness-site does. Text fields are 16px on
touch screens, so iOS doesn't zoom into them.

## Client

`@chealt/harness-ui-components/client` wraps the
[harness server API](https://www.npmjs.com/package/@chealt/harness-server):

```js
import { createHarnessClient } from "@chealt/harness-ui-components/client";

const client = createHarnessClient({ baseUrl: "http://127.0.0.1:4317", token });
await client.prompt(sessionId, "Fix the failing test");
const subscription = client.subscribe(sessionId, {
  onEntry: (entry, index) => {},
  onAgent: (event) => {},
  onStatus: ({ running }) => {},
});
subscription.close();
```

`listSessions({ limit })` asks the server for at most `limit` sessions;
without it the server's default applies. It has `listSessions`,
`createSession`, `getSession`, `updateConfig`, `prompt`, `resume`, `abort`, `dismiss`,
`listModels`, `listTools`, `subscribe` and `subscribeSessions`. Failed
requests throw a `HarnessApiError` with the `status`. The event stream
reconnects with backoff and resumes after the last entry it saw.

`subscribeSessions` streams session list changes (`GET /sessions/events`):

```js
const sessions = client.subscribeSessions({
  onSession: (item) => {}, // a list item, as listSessions returns
  onConnectionChange: (connected) => {},
  onUnavailable: () => {}, // the server refused the stream: poll instead
});
sessions.close();
```

It reconnects with backoff, except when the server refuses the first
connection (e.g. a 404 from a server without the endpoint): then it calls
`onUnavailable` once and stops.

## Session pages

The main export maps harness data to component props, so a server-rendered
page and the live updates agree:

- `messagesFromEntries(entries)`: `Transcript` messages from a session's
  entries, with tool results and artifact events (`session_artifact_events`
  entries) folded into their tool calls as `events` tags, and each tool call
  timed (`startedAt`, `endedAt`, ms) by its message and `toolResult` entry.
  Each assistant message has its `usage`, and each user message its turn's
  (every assistant message until the next prompt).
- Token use and cost: `usageOf(message)` reads the `usage` pi records on an
  assistant message as `{ input, output, cacheRead, cacheWrite, cost }`
  (`cost` is `usage.cost.total`, in USD), or undefined when it has none;
  `addUsage(a, b)` adds two; `sessionUsage(entries)` sums a session's
  assistant messages. `tokensIn(usage)` is everything the model read
  (`input`, `cacheRead` and `cacheWrite`). `usageLabel`, `usageDescription`,
  `usageRows`, `formatTokens` and `formatCost` format them.
- `artifactEventTag(event)`: an artifact event as a `{ label, href? }` tag
  for a tool call, e.g. "commit 1a2b3c4", "pushed main", "PR #42 created";
  only http(s) event URLs become links. Jira work item keys are shown
  as-is (`issue TEAM-13 created`). Undefined when it isn't an event.
- `sessionStatus({ running, needsResume, waiting })`: `running`,
  `interrupted`, `waiting` (its last reply asks the user something, from
  `metadata.waitingForUser`; labelled "Waiting for you") or `finished`,
  and `sessionTitle(entries)`.
- `toolCallAnchor(toolCallId)`: the element id of a tool call in a session
  log (`tool-<toolCallId>`), so other UI can link to it.
- `toolCallLinks(toolCalls, entries, now)`: the `ToolsUsed` groups, one per
  tool in the order first used, with each call numbered, described ("bash
  call 2, 3.2 s") and linked to its `#tool-<toolCallId>` anchor. Each link's
  `start` and `length` place it on the session's tool time (the gaps between
  calls left out, parallel calls overlapping, a running one lasting until
  `now`), as fractions; without times every call gets an equal slot.
  `toolCalls` is the metadata's index; when it's missing, or untimed and
  `entries` has calls, the assistant `toolCall` parts in `entries` (timed by
  their message and `toolResult`) are used instead.
- `artifactLinks(artifacts, { repo, host, events })`: the `SessionArtifacts`
  groups for a session's `{ commits, issues, prs }`, linking full commit SHAs
  and `#n` references to the artifact's own `repo` and `host`, else to `repo`
  (`owner/name`) on `host` (`github.com` by default, or `bitbucket.org`);
  unknown hosts get no links. Work items are labelled by their Jira key, and
  browse URLs become links. Abbreviated commit SHAs aren't linked, since
  GitHub and Bitbucket serve commit pages by full SHA only; a commit recorded
  with a URL keeps its link only when that URL has the full SHA. With
  `events`, an artifact gets `toolCalls: [{ action, anchor }]`: every call
  that touched it, in log order, once per call and action, each linked to
  its `#tool-<toolCallId>` anchor (see `toolCallAnchor`).
- `pickerValues(config)`: picker values from a harness config, and
  `configUpdate(values)`: the `PATCH /sessions/:id/config` body for them
  (a tool list becomes `tools.allow`).
- `durationSince(since, now)`: how long ago an ISO date was from `now` (ms,
  default `Date.now()`), in its largest whole unit ("3 days", "1 hour",
  "less than a minute"); `undefined` for a missing or invalid date.
- `shortAge(date, now)`: how long ago an ISO date was from `now`, short for a
  list's age column ("now", "5m", "3h", "2d", "4mo", "1y"); `undefined`
  for a missing or invalid date.

`@chealt/harness-ui-components/live` wires a server-rendered page to a session:

```js
import { connectSession } from "@chealt/harness-ui-components/live";

const connection = connectSession({
  root: document.body,
  client,
  sessionId,
  lastEventId, // the index of the last entry the page rendered
  decrypt, // optional, for end-to-end encrypted sessions
  onStatus: ({ running }) => {},
  onError: (error) => {},
  onNextSession: (id) => {}, // default: go to /sessions/{id}
});
```

The elements' `pi-prompt`, `pi-abort` and `pi-config-change` events call the
client, and the event stream adds entries to `<pi-transcript>`, streams the
running reply into it, and keeps `<pi-prompt-input>`, the session's
`<pi-session-list>` item and the side panel's `ToolsUsed` and `SessionUsage`
cards up to date: a reply's tokens and cost count when it ends.
When the harness CLI replaces the session with a new, resumed or forked one,
it appends a `harness-next-session` entry, and `onNextSession` gets the new
session's id. A `harness-question-dismissed` entry ends the wait, so the
session's status leaves `waiting` until another question.

`decrypt` is `{ entry(entry, sequence), agent(event) }`: each may be async,
and resolves to the plaintext frame, or to `undefined` to skip it. The
stream's entries and agent events are handled in the order it sent them, so
a page decrypts an encrypted session's live tail with the same key as its
entries.

`artifactsElement(document, artifacts, { repo, host, events })` builds the
element `SessionArtifacts.astro` renders (or `null` when there are none), for
artifacts only the browser can read, such as an end-to-end encrypted
session's once it's decrypted. As there, `events` adds each artifact's tool
call links.

`placeCard(root, name, card)` puts one of these cards in its place in the
page's side panel (usage, artifacts, tools used, then anything else), or
removes the one named by its class when `card` is null.

`toolsUsedElement(document, toolCalls, entries)` builds the element
`ToolsUsed.astro` renders (or `null` when there are none), for tool calls
only the browser can read, such as an end-to-end encrypted session's once
it's decrypted. It picks the calls as `toolCallLinks` does.

`sessionUsageElement(document, usage)` builds the element
`SessionUsage.astro` renders (or `null` without usage), and
`refreshSessionUsage(root)` re-renders the page's card from the usage in its
`<pi-transcript>`, as `connectSession` does when a reply ends.

`refreshToolsUsed(root)` re-renders the page's `ToolsUsed` card from the tool
calls in its `<pi-transcript>` (timed by their `data-started-at` and
`data-ended-at`), adding it or removing it as needed, as `connectSession`
does when calls stream in and finish.

## Dashboard

`dashboard({ issues, prs, sessions, ci, user })` builds the home page
dashboard from normalized sources, without fetching anything. Its items
extend the issue view model (`id`, `source`, `identifier`, `title`, `url`,
`stateType`, `updatedAt`) with `kind` (`issue` or `pr`), `assignees`,
`author` and `reviewRequestedFrom` (user ids in that source), `inReview`
(an issue in its tracker's review state), `draft`, `checks` (`failing`,
`pending`, `passing` or `none`), `review` (`approved`, `changes_requested`,
`review_required` or `none`), `waitingOnManualStep`, `fromSessions` (found
in a session's artifacts rather than a tracker), and `sessions`, the harness
sessions that worked on it (`{ id, status, finished }`). `user` maps each
source to the user's id in it, e.g. `{ github: "octocat", linear: "u1" }`.

It returns `{ attention, issues, prs }`:

- `issues`: the `ISSUE_BUCKETS` in rank order, each `{ id, label, empty, items }`:
  `in-progress` (a harness session hasn't finished it), `review` (review
  requested from the user, or in review and assigned to them), `assigned`
  and `unassigned`. `empty` is the text a bucket shows when it has no items.
- `prs`: the `PR_BUCKETS`, each in the same `{ id, label, empty, items }`
  shape: the user's PRs with `failing` checks, the user's other `open` PRs
  (including PRs found only in session data), PRs requesting the user's
  `review`, and PRs waiting for a `manual` step.
- `attention`: `{ kind, label, item, since }` in rank order
  (`ATTENTION_KINDS`): failing default branches (`ci`, `{ id, repo, branch,
  url, detail, updatedAt, since }`), the user's failing PRs, then sessions
  whose `status` is `waiting`. `since` is when the item got into that state:
  a branch's `since`, a PR's `checksSince`, else its `updatedAt`.

Only open items are ranked; an item found through several queries (the
same `id`) is merged and appears once, in its highest bucket, and items
that fit no bucket (e.g. assigned to someone else) are left out. Buckets
are ordered by most recent activity, and empty ones are kept.

## Contributing

See [DEVELOPMENT.md](https://github.com/chealt/pi/blob/main/packages/harness-ui-components/DEVELOPMENT.md).
