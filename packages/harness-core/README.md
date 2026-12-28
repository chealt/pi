# @chealt/harness-core

The runtime-agnostic core of the [pi durable harness](https://www.npmjs.com/package/@chealt/harness):
`DurableSessionManager`, `repairInterruptedToolCalls`, `detectArtifacts` and
`openDurableHarness`.

## Install

```sh
npm install @chealt/harness-core @chealt/harness-store
```

## Use

The core's own code uses no `node:*`, `bun:*` or `process` APIs. The file
system, the working directory and the store are injected, so the same code
can run on Bun, Node and Cloudflare Workers:

```js
import { openDurableHarness } from "@chealt/harness-core";
import { MemorySessionStore } from "@chealt/harness-store/interface";

const harness = await openDurableHarness({
  cwd: "/project",
  store: new MemorySessionStore(),
});
```

`cwd` and `store` are required; every other option is as documented in
[`@chealt/harness`](https://github.com/chealt/pi/blob/main/packages/harness/README.md#options), except `databasePath`
and `storeDirectory`, which belong to `@chealt/harness-cli`. For the Bun and
Node defaults, use `@chealt/harness-cli` or `@chealt/harness`. The core
does not read config files: pass the file's contents as `configDefaults`
(see [Config](https://github.com/chealt/pi/blob/main/packages/harness/README.md#config)).

`createDurableRuntime(options)` takes the same options and resolves to
`{ runtime, harness }`: a pi `AgentSessionRuntime` on the durable session,
for pi's own `InteractiveMode`. It leaves extensions unbound, since
`InteractiveMode` binds them with its UI. `/new` replaces the runtime's
session with a new durable session in the same store, configured from the
same options; pi's `/resume`, `/fork`, `/clone` and `/import` are refused
(`durableSessionGuard`).

Sessions compact once their context exceeds 250,000 tokens, unless the
settings set `compaction.reserveTokens` (see
[Compaction](https://github.com/chealt/pi/blob/main/packages/harness/README.md#compaction)).

Everything is exported from the package entry, `@chealt/harness-core`.

## Artifacts

`detectArtifacts(messages)` takes a session's messages or entries and returns
the commits, issues and pull requests its bash tool calls produced, in the
order they were produced and without duplicates. It reads `git commit`,
`git push`, `gh pr create` and `gh issue create`, and for Bitbucket Cloud and
Jira: pushes to bitbucket.org, PRs and issues created through Bitbucket's API
(a POST to its pull request or issue API) or `twg bb prs create`, and Jira
work items created with `twg|acli jira workitem create[-bulk]`, `twg|acli jira
workitem clone` or `twg jsm request create`. A GitHub link directly after a
quote is ignored: `gh` prints bare links, while a quoted URL can be code or
test data in the same command. Commands that only list or view those
artifacts are ignored:

```js
detectArtifacts(entries, { resolveCommit });
// [{ type: "commit", ref: "1a2b3c4", branch: "agent/x", repo: "o/r",
//    url: "https://github.com/o/r/commit/1a2b3c4d5e…" },
//  { type: "pr", ref: "o/r#5", url: "https://github.com/o/r/pull/5" }]
```

A commit has a `branch` when git prints one (it doesn't on a detached HEAD),
and gets a `repo` and `url` once a `git push` in the same command or a later
one names the GitHub or Bitbucket remote for that branch, unless the branch
was amended or rebased in between (the commit never reached GitHub or
Bitbucket then). Bitbucket artifacts also carry `host: "bitbucket.org"`, and
their PR/issue refs are `bitbucket.org/owner/repo#n`.

GitHub and Bitbucket serve commit pages by full SHA only, and `git commit`
prints an abbreviated one, so the `url` needs `resolveCommit(sha)`, which
returns the full SHA (e.g. from `git rev-parse`) or undefined. Without it, a
commit gets no `url`. `openDurableHarness` and `DurableSessionManager` take
it as the `resolveCommit` option; `@chealt/harness-cli` passes one for the
session's working directory.

`DurableSessionManager` records them automatically: after each tool result
it appends a `session_artifacts` entry with the artifacts the session doesn't
have yet, so its stored metadata stays current while it runs.

`detectArtifactEvents(messages)` returns what those tool calls did, one
event per action, each with the `toolCallId` that did it and the
`timestamp` of its result (when the entries or messages have one):

| kind     | actions                                                | from                                          |
| -------- | ------------------------------------------------------ | --------------------------------------------- |
| `commit` | `created`                                              | `git commit`                                  |
| `branch` | `pushed`, `force-pushed`, `rebased`                    | `git push`, `git rebase`                      |
| `pr`     | `created`, `merged`, `closed`, `reopened`, `commented` | `gh pr create\|merge\|close\|reopen\|comment` |
| `issue`  | `created`, `closed`, `reopened`, `commented`           | `gh issue create\|close\|reopen\|comment`     |

Bitbucket Cloud PRs and issues are detected from POSTs to
`api.bitbucket.org/2.0/repositories/<owner>/<repo>/pullrequests` or `/issues`
and the `bitbucket.org` links in their output; they get `created`. On
Bitbucket Cloud and Jira, `twg bb prs create|merge|decline|comment create`
give a PR `created`, `merged`, `closed` (declined) and `commented`;
`twg|acli jira workitem create|clone`, `twg jsm request create` and
`twg|acli jira workitem comment create` give a Jira work item `created` and
`commented`. Bitbucket artifacts have `host: "bitbucket.org"` and refs like
`bitbucket.org/owner/repo#7`; a work item's ref is its key (`TEAM-12`), and
its URL its `<site>/browse/<key>` page when the output names the site.

The manager records the new ones as a `session_artifact_events` entry too.

## Contributing

See [DEVELOPMENT.md](https://github.com/chealt/pi/blob/main/packages/harness-core/DEVELOPMENT.md).
