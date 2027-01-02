---
name: documentation-sweep
description: Update every document a change makes stale before pushing. Use whenever you change behaviour, configuration, routes, environment variables, exports, CLI options or help, workflows, UI controls and pages, or the pull request description.
---

# Documentation sweep

PR review checks the diff against every document that describes the changed
behaviour. Missing updates cause review rounds and fix commits. Find and fix
all stale claims before you push.

## 1. List the changed names and behaviour

Read your diff and list every name that other documents can mention:

- HTTP routes, methods, request fields, response fields and status codes
- configuration keys, environment variables, secrets and defaults
- CLI commands, options, help text and tool descriptions
- exported functions, classes, constants and package entry points
- backfill versions, file names, package names and worker names
- UI pages, controls, labels, buttons and form actions
- workflow file names, triggers, jobs, path filters and secrets
- each new item that belongs in an existing table, index or list

Also list every changed rule that has no new name. These are easy to miss:

- what is left out, kept or shown as recorded
- filtering, parsing, quoting or matching rules
- defaults, fallback order and read-only or write limits
- which pages show a control, card or form action
- what replaces, dismisses or expires something

## 2. Search the whole repository

Search for each changed name and for the old wording and claims it replaces.
Do not stop at identifiers: search for the prose that describes the old
behaviour too. Search also for the tables, lists and repeated claims around
the changed area. A new route, permission or option is missing from a table
or list even when that table or list does not contain the new name. Check
every hit, including the places that are easy to miss:

- `docs/`: `architecture.md`, `CI.md`, `DEVELOPMENT.md`,
  `TESTING_GUIDELINES.md` and the other guides
- the root `README.md` and every `packages/*/README.md`, including
  behaviour bullets, route and API tables, response fields and lists of
  documents that must stay in step
- the site docs and copy under `packages/harness-site/src/pages/`, including
  `docs/issue-sources.astro` and `docs/runners.astro`; the
  [harness-site README](../../../harness-site/README.md) says what must stay
  in step
- CLI help text, tool descriptions, code comments and JSDoc, including
  parameters, return values and module header comments
- workflow comments and the prompts in `.github/*.md`
- the pull request description, including its summary bullets, examples and checks

## 3. Update every stale claim

Read each hit in context. Do not only add the new behaviour: remove or
rewrite sentences, tables, examples and comments that are now false. A
behaviour described in a package README and in the site docs needs updates in
both places, and in every other place that repeats the same claim. This
includes every copy of a permission list, option list, branch or path
format, and condition or default. Make all copies agree with the code, and
state each condition or format exactly. When you find one stale claim, keep
searching and update all of them in the same pass. Follow the style of the
surrounding document.

When a change adds, removes, requires or reads an environment variable or
secret, update every setup section and every environment variable table that
lists it. Also update every workflow comment that describes it. Check that
the default model, provider and purpose agree in every copy.

Keep the pull request description in step with the branch. When a later
commit changes behaviour, a default, an example or a model chain, update the
description with `gh pr edit` before you push. A stale description causes a
review round.

## 4. Check before pushing

Search the changed names and the old claims again and read the remaining
hits. Run `bun run format` and, for Markdown changes, `bun run lint:md`. The
pre-commit hook checks formatting and Markdown lint, not stale claims.
