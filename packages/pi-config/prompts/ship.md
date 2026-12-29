---
description: Check, commit, push and open a pull request for the current change
argument-hint: "[issue number]"
---

Ship the current change${1:+ for issue #$1}.

1. `bun run format`, then `bun run lint` and `bun run format:check`. Run the
   tests of the packages you changed (AGENTS.md). When CSS changed, run
   `packages/pi-config/skills/css-sustainability/scripts/check.sh`. For
   changes to `harness-ui` or `harness-ui-components` styles, colors or UI,
   run `bun run --cwd packages/harness-ui test:e2e`; its axe check catches
   WCAG contrast failures and its `@ui` screenshots show the change.
2. Read and follow `packages/pi-config/skills/documentation-sweep/SKILL.md` to
   update every README, doc, site page, code comment and help text the change
   makes stale (AGENTS.md), and check off each requirement of the issue.
3. Commit with a conventional commit message${1:+ ending in (#$1)}, push
   the branch, and open a pull request: what changed and why as bullets,
   what's tested, and anything the reviewer must check or decide. Do not
   add a `Co-authored-by` trailer to the commit or the pull request.
4. Reply with the pull request's URL and anything left open, briefly.
