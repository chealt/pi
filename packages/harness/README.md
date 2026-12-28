# @chealt/harness

A durable harness for pi's coding agent.

It is the default pi coding agent — the same tools, extensions, skills,
prompt templates, themes, `AGENTS.md` discovery, settings, model runtime
and compaction — on a SQLite database that survives a crash. Every entry
the agent acts on is committed before the next step, and a restart can
reopen the transcript, fill in the tool calls it interrupted, and keep
going.

It is an umbrella package that re-exports these, which can also be used
on their own:

| Package                                                                        | Contents                                                                                  |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| [`@chealt/harness-store`](https://www.npmjs.com/package/@chealt/harness-store) | `SessionStore` interface, `MemorySessionStore`, `SqliteSessionStore`, `JsonlSessionStore` |
| [`@chealt/harness-core`](https://www.npmjs.com/package/@chealt/harness-core)   | `DurableSessionManager`, repair, runtime-agnostic `openDurableHarness`                    |
| [`@chealt/harness-cli`](https://www.npmjs.com/package/@chealt/harness-cli)     | `openDurableHarness` with Bun/Node defaults, `createHarnessLogger`, the CLI               |

`openDurableHarness` from this package is the one in `@chealt/harness-cli`:
it defaults `cwd` to `process.cwd()` and the store to SQLite. The core one
needs both injected.

## Install

```sh
npm install @chealt/harness
```

## Why

The default harness appends a session's entries to a JSONL file as it
goes, but without an fsync, and a process that dies in the middle of a
turn leaves an assistant message with a tool call and no tool result,
which the model protocol does not accept. This package closes that gap:

- `DurableSessionManager` commits each entry to a `SessionStore` before
  returning, rather than trusting the OS to flush it. It also records the
  commits, issues and pull requests its bash tool calls produce, so stored
  session metadata stays current as the run continues.
- `SqliteSessionStore` (the default) keeps the transcript in one SQLite
  database, in WAL mode with `synchronous = FULL`, so a commit that
  returns is on disk.
- `JsonlSessionStore` is an alternative: one line per entry, fsynced, and
  a torn last line is ignored on read.
- `repairInterruptedToolCalls` appends an error result for every tool call
  a restart interrupted, before the agent builds its context, so the run
  can continue and verify a change whose outcome is unknown. Calls of a
  reply that failed or was aborted never ran and get no result; results
  that earlier versions added for them are hidden from the model.

## Use

```js
import { openDurableHarness } from "@chealt/harness";

const harness = await openDurableHarness({ cwd: process.cwd() });
try {
  await harness.prompt("Find the flaky test in packages/app");
  console.log(harness.sessionId);
} finally {
  await harness.close();
}
```

Continue the session later:

```js
const harness = await openDurableHarness({
  cwd: process.cwd(),
  sessionId: "0198f3c2-...",
  resume: true,
});
```

`resume()` repairs interrupted tool calls and continues a run whose last
message is a user or tool result. It does nothing when the run finished.
It continues the agent loop directly, so a provider error during the
resumed turn is thrown to the caller instead of being retried.

### Options

| Option                        | Meaning                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------ |
| `cwd`                         | Project directory (default: `process.cwd()`)                                   |
| `agentDir`                    | Agent directory (default: `getAgentDir()`)                                     |
| `store`                       | A `SessionStore`; overrides both paths below                                   |
| `databasePath`                | SQLite file (default: `<agentDir>/harness/harness.sqlite`)                     |
| `storeDirectory`              | JSONL directory, instead of SQLite                                             |
| `sessionId`                   | Continue this session                                                          |
| `entries`                     | Load these entries instead of reading the store                                |
| `resume`                      | Resume as soon as the harness opens                                            |
| `approve`                     | Trust project resources; otherwise the saved trust wins                        |
| `settingsManager`             | A `SettingsManager`                                                            |
| `modelRuntime`                | A `ModelRuntime`                                                               |
| `model`                       | A `Model`                                                                      |
| `modelId`                     | A model id, or `provider/model`; same as `config.model`                        |
| `thinkingLevel`               | Thinking level; same as `config.thinking`                                      |
| `config`                      | Harness config; overrides the session and the file                             |
| `configDefaults`              | Config under the session's; default: the config file                           |
| `configPath`                  | Config file, instead of the default locations                                  |
| `scopedModels`                | Models the session may switch between                                          |
| `tools`                       | pi's tool registry allowlist; prefer `config.tools`                            |
| `excludeTools`                | Tool names to unregister; prefer `config.tools`                                |
| `noTools`                     | Start with no tools                                                            |
| `customTools`                 | Extra tool definitions                                                         |
| `extensionFactories`          | Inline extensions, added after the built-ins                                   |
| `storeExtensionFactories`     | `(store) => ({ name, factory })` extensions from the store                     |
| `extensionFlagValues`         | Values for extension `--flag` options                                          |
| `builtinExtensions`           | `false` to skip codemode, tool search and MCP                                  |
| `resourceLoaderOptions`       | Passed to `DefaultResourceLoader`                                              |
| `resourceLoaderReloadOptions` | Passed to `resourceLoader.reload()`                                            |
| `modelRuntimeSignal`          | Signal for the model runtime's network calls                                   |
| `sessionStartEvent`           | The event `bindExtensions()` emits                                             |
| `bindings`                    | UI context, abort and shutdown handlers, error listener                        |
| `mode`                        | Extension mode: `print` (default), `tui`, `rpc`, `json`                        |
| `logger`                      | A trace logger from `createHarnessLogger()`                                    |
| `resolveCommit`               | `(sha) => fullSha` for GitHub commit links (default: `git rev-parse` in `cwd`) |

The returned object has `session`, `sessionManager`, `store`, `services`,
`sessionId`, `modelFallbackMessage`, `prompt()`, `resume()`, `close()`,
`getConfig()` and `configure()`.

### Config

A harness config sets the model, thinking level, active tools and writing
style:

```json
{
  "model": "anthropic/claude-sonnet-4-5",
  "thinking": "medium",
  "tools": { "allow": ["read", "grep", "bash"], "deny": ["bash"] },
  "simplifiedEnglish": true
}
```

- `model`: a model id, or `provider/model`.
- `thinking`: `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`.
  A level the model does not support is an error, not silently clamped.
- `tools.allow`: activate only these built-in and extension tools; without
  it, the default tools are active. `tools.deny`: never activate these.
  Unknown names are ignored. Tools stay registered, so a later change can
  turn them back on.
- `simplifiedEnglish`: the agent writes English in the style of
  [ASD-STE100 Simplified Technical English](https://www.asd-ste100.org/):
  short sentences, common words, active voice. On by default; `false` turns
  it off. It adds a summary of the rules to the system prompt, not the
  standard's dictionary, so the output is not certified STE. Instructions
  from you or the project about language or style have priority.

The config comes from, lowest precedence first:

1. The config file: `<agentDir>/harness.json`, overridden by the project's
   `.pi/harness.json` (or only `configPath`/`--config` when given). The
   project file is read whether or not the project is trusted.
2. What the session recorded, when it is reopened with `sessionId`.
3. The `config`, `modelId` and `thinkingLevel` options (CLI flags).

Keys merge one at a time: `model`, `thinking`, `simplifiedEnglish`,
`tools.allow` and `tools.deny` each come from the highest layer that sets them.

`simplifiedEnglish` is not recorded in the session: each open reads it from
the config file or the `config` option, and `configure()` refuses it.

The rest of the effective config is recorded in the session (pi's
`model_change` and `thinking_level_change` entries, and a
`chealt-harness-config` custom entry for tools), so `resume` and `--session`
reopen with the same model, thinking level and tools. `harness.getConfig()`
returns it. Change it between turns with `configure()`, which records the
change as new entries:

```js
await harness.configure({ model: "openai/gpt-5", thinking: "high" });
await harness.configure({ tools: { deny: ["bash"] } }); // replaces tools
```

`mergeHarnessConfig`, `validateHarnessConfig`, `filterToolNames` and
`loadHarnessConfig` are exported for tools that build a config themselves.

### Compaction

A session compacts automatically once its context exceeds 250,000 tokens,
even when the model's context window is larger. Models with a smaller window
compact as in pi, when fewer than 16,384 tokens of it are free. With a virtual
model, the window is that of the model it routes to.

pi's [compaction settings](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/compaction.md#settings)
win over this default: a `compaction.reserveTokens` in `settings.json`, or in
`compaction.modelOverrides` for the selected model, replaces the limit. For
pi's own behaviour, which uses nearly the whole window:

```json
{ "compaction": { "reserveTokens": 16384 } }
```

### Stores

`SqliteSessionStore` (the default), `JsonlSessionStore` and
`MemorySessionStore` are included. A store is an object with:

- `read(id)` — the entries in append order, or `undefined`
- `write(id, entries)` — replace a session
- `append(id, entry)` — commit one entry before returning
- `list()` — the session ids
- `close()` — release resources

The manager calls `append()` for every entry, so an implementation that
returns before the entry is durable is not a durable store.

The default database is `<agentDir>/harness/harness.sqlite`, which is
`~/.pi/agent/harness/harness.sqlite`. Pass `databasePath` or `--db` to
move it, or `storeDirectory`/`--store` to use JSONL instead.

## CLI

The package installs the `chealt-harness` command:

```sh
npx chealt-harness "Explain the Worker's rate limiting"
npx chealt-harness --session 0198f3c2-... --resume
```

It runs on the current directory. Pass `--cwd <dir>` to run it on another
project.

With no prompt, `chealt-harness` opens pi's own interactive TUI on the
durable session: the same editor, commands, themes, keybindings and
extensions as `pi`, plus the sync status and `/sync` (see
[`@chealt/harness-cli`](https://github.com/chealt/pi/blob/main/packages/harness-cli/README.md#interactive)).
With a prompt, it runs one turn and exits.
The assistant's text and the progress trace stream to standard output;
warnings, failures and the session id go to standard error. `--store`,
`--session`, `--resume`, `--approve`, `--model`, `--thinking`,
`--tools <a,b>`, `--no-tools <a,b>`, `--config <path>`, `--agent-dir` and
`--cwd` are the options. See [Config](#config) for how they combine with
the config file and a reopened session.

## Logging

`createHarnessLogger()` turns session events into a readable,
line-oriented trace. Pass it as the `logger` option:

```js
import { createHarnessLogger, openDurableHarness } from "@chealt/harness";

const logger = createHarnessLogger();
const harness = await openDurableHarness({ cwd: process.cwd(), logger });
try {
  await harness.prompt("Find the flaky test");
} finally {
  await harness.close();
}
```

The harness subscribes the logger to `session.subscribe()` and
unsubscribes it on `close()`. Progress goes to stdout: the session id,
assistant text, tool calls with their command or path, and compaction and
retry outcomes. Warnings and failures go to stderr: retry starts, failed
tool calls, assistant errors, aborted runs and failed compaction. Every
line starts with `[harness]`; pass `prefix` to change it.

`log()`, `warn()` and `error()` are available for caller-specific phases,
and `write`/`writeError` replace the default stdout/stderr writers. This
is the same logger the CLI uses, and a front end such as
[`@chealt/issue-agent`](https://github.com/chealt/pi/blob/main/packages/issue-agent/README.md) can reuse it with its
own prefix.

## Feature parity

| Default harness feature                          | Here                              |
| ------------------------------------------------ | --------------------------------- |
| Built-in tools (`read`, `bash`, `edit`, `write`) | Yes                               |
| Extensions, skills, prompt templates, themes     | Yes                               |
| `AGENTS.md` and other context files              | Yes                               |
| Global and project settings, project trust       | Yes                               |
| Model runtime, `auth.json`, `models.json`        | Yes                               |
| Extension providers and virtual models           | Yes (e.g. model fallback)         |
| Compaction, retries, steering, follow-ups        | Yes; compacts at 250k tokens      |
| `codemode`, `tool_search`, MCP                   | Yes, as built-in extensions       |
| TUI, RPC and JSON front ends                     | Session and `mode` only           |
| `llama.cpp` provider, login, update              | No                                |
| pi's own JSONL session files                     | SQLite by default; JSONL optional |

The harness calls the same SDK entry points as the `pi` CLI:

- `createAgentSessionServices` loads extensions, skills, prompt templates,
  themes, `AGENTS.md` and settings, registers extension providers and
  virtual models, and refreshes the model runtime.
- `createAgentSessionFromServices` builds the same `AgentSession`, tools,
  compaction, retries, steering and follow-up queues.
- `codemode`, `tool_search` and MCP are loaded as built-in extensions, as
  the CLI loads them.

That means pi extensions (such as model fallback and handoff), prompts,
`.pi/settings.json`, and the built-in tools all work unchanged.

Not included, because they are layers above the session rather than the
session itself:

- The terminal UI, RPC mode and JSON mode as a complete CLI. The harness
  exposes `mode` and the `AgentSession`, so a front end can be built on it.
- The `llama.cpp` built-in provider, `pi` login and update commands, and
  the CLI's model-pattern resolution. Use `modelId` or pass a `Model`.
- pi's own JSONL session files. The store uses the same format, but the
  default harness does not read this package's store and vice versa.

## Contributing

See [DEVELOPMENT.md](https://github.com/chealt/pi/blob/main/packages/harness/DEVELOPMENT.md).
