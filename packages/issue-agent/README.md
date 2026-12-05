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

The driver also looks for an open `agent/issue-<number>` pull request
before splitting, so an agent that opened the PR but timed out while
writing the result file still counts as delivered.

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
`cheap`, or `provider/model` such as `radius/claude-opus-5-5`. Without the
label the harness uses the repository's default model and thinking level.
`ISSUE_AGENT_MODEL` and `ISSUE_AGENT_THINKING` override both for an
operator.

## Setup

The workflow is `.github/workflows/issue-agent.yml`. It needs one
repository secret with pi credentials:

- `RADIUS_API_KEY` — written to `~/.pi/agent/auth.json` as the Radius API
  key, which is what the repository's `fallback/auto` model chain uses; or
- `PI_AUTH_JSON` — a complete `auth.json` object, for another provider.

It also uses the workflow's `GITHUB_TOKEN` with `actions`, `contents`,
`issues` and `pull-requests` write permission.

GitHub does not start workflows for events caused by `GITHUB_TOKEN`, so
sub-issues created with it would not trigger this workflow on their own.
The workflow handles that by dispatching each sub-issue explicitly with
`gh workflow run`, which is exempt from the restriction. If you set an
`ISSUE_AGENT_TOKEN` secret (a fine-grained PAT with issues, contents,
pull-requests and workflows write), the normal `issues.opened` event does
the job and the explicit dispatch is turned off. Commits pushed with
`GITHUB_TOKEN` do not trigger other workflows; the issue workflow does
not depend on them.

`workflows: write` is easy to miss and only matters once the agent edits
`.github/workflows/*`: without it GitHub rejects the push with
`refusing to allow a GitHub App to create or update workflow ... without
workflows permission` (classic PATs say `without workflow scope`), the
agent blocks the issue, and the work stays on the runner. A GitHub App
installation token needs the same `Workflows` repository permission, and
the App must be re-approved on the repository after granting it.

The secret is passed to `actions/checkout` as `token:` for a reason.
Checkout persists its token as git's credential, and that is what the
agent's `git push` uses; `GH_TOKEN` only reaches the `gh` CLI. Setting
the secret without handing it to checkout leaves git authenticated with
the workflow's `GITHUB_TOKEN`, which can never be granted `workflows`,
so every push that touches a workflow file fails no matter what the PAT
allows.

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
