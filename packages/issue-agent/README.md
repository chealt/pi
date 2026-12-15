# @chealt/issue-agent

A GitHub issue workflow on top of the
[pi durable harness](../harness/README.md). Opening an issue starts one
agent run with a five-minute budget. Removing an `agent:blocked` label
starts a fresh attempt at the same issue:

- if the issue can be delivered in that time, the agent opens a pull
  request and the workflow comments its URL on the issue;
- if it cannot, the agent writes a plan of smaller sub-issues and the
  workflow creates them under the parent. Opening a sub-issue triggers
  the same workflow, one level deeper.

The recursion stops at `ISSUE_AGENT_MAX_DEPTH` (three by default). An
issue at the limit is labelled `agent:blocked` and gets a comment instead
of more sub-issues.

## How it works

The agent gets a stable durable session per issue, named
`issue-<owner>-<repo>-<number>`. The SQLite transcript and the plan/result
files are cached between runs, so rerunning a job reopens the same session
and repairs an interrupted tool call instead of starting over.

The prompt gives the agent a protocol:

1. Before editing, write a plan to `.pi/issue-agent/<number>.plan.json`:
   `{"decision":"deliver"|"split","reason":"…","subtasks":[…]}`.
   A `split` plan has two to six sub-issues. A `deliver` plan carries
   fallback sub-issues in case the run runs out of time.
2. For `deliver`, work on `agent/issue-<number>`, test, commit, push and
   open a pull request whose body contains `Closes #<number>`, then write
   `.pi/issue-agent/<number>.result.json` with
   `{"status":"delivered","pr":"<url>"}`.
3. At the deadline the driver aborts the session. If the plan was
   `deliver` but no pull request exists, it splits using the fallback
   sub-issues. If there is no plan at all, it blocks the issue with a
   comment.
4. If the work is already on the default branch, the agent writes
   `{"status":"done","reason":"…","pr":"<url>"}` and the driver closes
   the issue as completed instead of blocking it.

A delivered or done issue loses its `agent:blocked` label. Closed issues
are never picked up again. When a sub-issue closes, the workflow closes
its parent once every sub-issue in the parent's "Split into" comment is
closed as completed, and walks up every level the same way.

The driver also looks for an open `agent/issue-<number>` pull request
before splitting, so an agent that opened the PR but timed out while
writing the result file still counts as delivered.

## Logs

The workflow log is the agent's live trace. It uses the harness
[`createHarnessLogger`](../harness/README.md#logging) with the
`[issue-agent]` prefix. Every phase starts with an `[issue-agent]` line:
the issue and depth, the session and model, the prompt and budget, the
plan decision and the final outcome. Assistant text streams as it is
produced, and every tool call gets one line with its command or file
path, followed by `done` or `failed`. Progress goes to stdout; warnings
and failures go to stderr. Retries, compaction, the warning steer and
the deadline abort are logged too, so a run that stalls or times out is
obvious without downloading the durable session.

## Labels

| Label           | Effect                                               |
| --------------- | ---------------------------------------------------- |
| `artisan`       | The agent does not pick the issue up at all.         |
| `model:<id>`    | Use that model instead of the repository default.    |
| `agent:blocked` | Added by the driver when it cannot deliver or split. |

Removing `agent:blocked` triggers the workflow again. The driver forgets
the restored blocked result, so the new run starts over instead of
immediately re-blocking the issue.

`model:` accepts anything the harness accepts: a model id such as
`radius/deepseek-v4.1-flash`, or `provider/model` such as
`radius/claude-opus-5-5`. Without the label the harness uses the
repository's default model and thinking level. `ISSUE_AGENT_MODEL` and
`ISSUE_AGENT_THINKING` override both for an operator.

## Setup

The workflow is `.github/workflows/issue-agent.yml`. It needs one
repository secret with pi credentials:

- `RADIUS_API_KEY` — written to `~/.pi/agent/auth.json` as the Radius API
  key, which is what the repository's `fallback/auto` model chain uses; or
- `PI_AUTH_JSON` — a complete `auth.json` object, for another provider.

It also needs an `ISSUE_AGENT_TOKEN` secret, and fails before the agent
starts when it is missing: a fine-grained PAT with contents, issues,
pull-requests and workflows write, scoped to the repository. The
workflow's `GITHUB_TOKEN` is not a substitute. It cannot be granted
`workflows`, so once the agent edits `.github/workflows/*` GitHub rejects
the push with `refusing to allow a GitHub App to create or update
workflow ... without workflows permission` (classic PATs say `without
workflow scope`), the agent blocks the issue, and the work stays on the
runner. A GitHub App installation token needs the same `Workflows`
repository permission, and the App must be re-approved on the repository
after granting it.

The PAT reaches git through `actions/checkout`'s `token:`, which persists
it as git's credential; `GH_TOKEN` only reaches the `gh` CLI. Pushes and
issues made with a PAT trigger workflows normally, so sub-issues are
picked up by their own `issues.opened` event and the driver's explicit
`ISSUE_AGENT_DISPATCH_SUB_ISSUES` fallback stays off.

### Cloud sync

Set the `CHEALT_SYNC_URL` repository variable (a variable, not a secret)
to the [`harness-cloud`](../harness-cloud/README.md) origin, for example
`https://chealt-harness-cloud.chealt.workers.dev`, to upload every agent
session. Set the `CHEALT_SYNC_TOKEN` repository secret to a sync token
from the UI's `/tokens`; the sessions then belong to that token's user.
Without the secret, the job's `id-token: write` lets the harness exchange
the workflow's OIDC token for a one-hour sync token after every prompt,
and the sessions belong to the repository owner. The OIDC fallback needs
the variable; the secret also syncs without it, to the default deployed
harness-cloud. If the upload fails, the run continues unsynced.

On harness-cloud, map the repository to an owner:

- add the repository (`owner/repo`, or `owner/*`) to
  `ALLOWED_REPOSITORIES`; other repositories' OIDC tokens are rejected;
- without `CHEALT_SYNC_TOKEN`, the sessions belong to
  `github:<repository owner>`, for example `github:chealt`;
- add `org:username` pairs to `ORG_MEMBERS` so those users can read the
  agent's sessions in the UI.

## Options

The CLI reads these environment variables:

| Variable                          | Default         | Meaning                          |
| --------------------------------- | --------------- | -------------------------------- |
| `GITHUB_REPOSITORY`               | —               | `owner/repo`                     |
| `ISSUE_NUMBER`                    | event           | Issue to process                 |
| `ISSUE_AGENT_CWD`                 | cwd             | Project directory                |
| `ISSUE_AGENT_BUDGET_SECONDS`      | `300`           | Hard agent budget                |
| `ISSUE_AGENT_WARNING_SECONDS`     | `30`            | When to ask the agent to stop    |
| `ISSUE_AGENT_MAX_DEPTH`           | `3`             | Maximum sub-issue nesting        |
| `ISSUE_AGENT_BLOCKED_LABEL`       | `agent:blocked` | Label for stopped issues         |
| `ISSUE_AGENT_SUBTASK_LABELS`      | empty           | Comma-separated sub-issue labels |
| `ISSUE_AGENT_DISPATCH_SUB_ISSUES` | `false`         | Dispatch each new sub-issue      |
| `ISSUE_AGENT_MODEL`               | settings        | Model override                   |
| `ISSUE_AGENT_THINKING`            | settings        | Thinking level override          |

Run it locally from the repository root:

```sh
GITHUB_REPOSITORY=chealt/pi ISSUE_NUMBER=42 bun run issue-agent
```

## Security

The agent runs issue text as instructions, with write access to the
repository and the model credentials. Treat it like any other automation
that reacts to user input: keep the workflow on a trusted branch, review
the pull requests it opens, and use the `artisan` label to keep sensitive
issues away from it.
