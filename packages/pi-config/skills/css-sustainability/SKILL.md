---
name: css-sustainability
description: Write and self-review CSS so the "CSS sustainability check" on pull requests passes. Use whenever you add, change, move or delete CSS (*.css files, global.css, or class names in *.astro and src/elements/*.js), and before pushing a branch that touches CSS.
---

# CSS sustainability

Every pull request that changes a `.css` file is reviewed by an LLM against
`docs/CSS_GUIDELINES.md` (prompt: `.github/css-sustainability-check.md`).
It fails on `VERDICT: CHANGES NEEDED`. Catch what it would catch before you
push.

## Before writing CSS

1. Read `docs/CSS_GUIDELINES.md` in full.
2. Skim `packages/harness-ui-components/src/components/global.css` for the
   tokens, base rules (`:where(...)`) and utilities (`.stack`, `.row`,
   `.card`, `.plain`, `.nav-row`, `.mono`, `.visually-hidden`, …) that
   already exist. Compose them instead of writing new declarations.

## Checklist for every rule you add or change

The check flags problems in what the pull request touches, so review the
whole rule you edit, not only your new lines.

- **Repetition**: grep `packages/harness-ui*` and `packages/pi-ui-*` for
  the same declarations. Used in two places → one base rule, utility or
  token in `global.css`. Moving CSS between files means deleting the
  original. Don't move a single component's styles into `global.css` before
  a second component uses them; a shared utility needs two consumers (or a
  shared component like `Status.astro`). When you add or rename a shared
  utility, replace every existing copy of its declarations and add the
  class to that markup, not only the new consumer: a new `.ruled` must
  remove the remaining `border-block-end` copies, `.tabular` the remaining
  `font-variant-numeric`, and `.underlined` the remaining
  `text-decoration: underline`.
- **Redundancy**: don't restate what a base rule, utility, the block, or
  the browser default already sets. Check the cascade: e.g. a
  `&:hover { text-decoration: none }` under a class that already sets it
  after `:where(a):hover` changes nothing — delete it. Don't duplicate the
  shared `:focus-visible`, `:disabled` or `[hidden]` declarations; extend
  the base rule to the new element instead (checkboxes/radios keep the ring
  on their label).
- **Composition**: adjust a utility through its variable hook
  (`--stack-gap`, `--row-align`, `--chip-*`) rather than redeclaring the
  same property. Don't combine utilities whose declarations conflict (e.g.
  `.card` + `.plain` leaves the card border dead), and don't drop a utility
  class from markup while still needing its style.
- **Spacing**: in a flex/grid parent with `gap`, don't add margins to
  children (`margin-block-end` on one child is a common failure). Adjust
  the gap, or use padding inside the child.
- **Logical properties**: `margin-inline`, `padding-block`,
  `inset-inline-start`, and logical corners (`border-end-end-radius`, not a
  four-value physical `border-radius` that encodes a direction).
- **Specificity**: classes only (no IDs, tags, `div.card`); nest one level
  under the component's block; don't nest a block that is already unique
  under another block; no `!important` outside documented base rules. Never
  override a shared rule or utility at equal specificity (`.index-card
  .group` vs `.session-tools .group`, `.chip` vs `.status-label`): it depends
  on stylesheet order. Use the utility's hook or `:where()` on the shared
  rule. Don't style all children with a wrapper rule like `.docs > *`: it
  also catches shared blocks such as `.section-head`, overriding their
  `--stack-gap` or sizes at equal specificity; scope it to your own child
  classes, exclude them, or use `:where()`. Make state rules win as
  expected: hover must not out-specify `[aria-current="page"]`, and a
  component `box-shadow` must not hide the shared `:focus-visible` ring.
- **Values**: colors, spacing, sizes, radii, durations, z-index from
  `var(--…)`; `px` only inside a custom property; colors as
  `oklch()`/`light-dark()` tokens in `global.css`. Local variables take
  token values too (`--track-block-size: var(--spacing-md)`), not new
  literals. Derive a sum once from tokens (e.g. wide page width from the
  column, panel and gap), not repeated or renamed in another package.
- **Placement**: component CSS is co-located with its component, imported
  in its frontmatter, and styles only that component's classes. Don't
  style another component's children from your stylesheet; give it a hook
  of its own.
- **Naming**: no BEM; block class + short children + modifiers styled only
  in combination (`&.tight` under `.stack`); a modifier
  must not share a name with another component's block or be styled alone.
- **Dead CSS**: when markup loses a class, delete its rules in the same
  change; when rules are deleted, remove the dead class from the markup.
  Grep `.astro` and `src/elements/*.js` before calling a class unused or
  used, and check every class in changed markup is styled.
- **Robustness**: `min-`/`max-` sizes over fixed sizes (don't fix a
  control's `block-size`), mobile-first `min-width` queries, merged media
  queries, `prefers-reduced-motion`, `:focus-visible` (and beware
  `overflow: hidden` clipping focus rings). Reset browser defaults that
  break layout: a `<fieldset>` keeps a default inline margin and
  `min-inline-size`, so as a layout container it needs `margin: 0` and
  `min-inline-size: 0`.

## Before pushing

1. `bun run lint` in each package whose CSS changed (Biome catches hex
   colors, `px`, duplicate properties). If you changed colors or tinted
   labels (`.chip`, `.soft-label`, status tokens), run
   `bun run --cwd packages/harness-ui test:e2e`: axe catches WCAG contrast
   failures in both themes.

2. Run the check locally, the same way CI does (uses DeepSeek credentials in
   `~/.pi/agent/auth.json`; set `CSS_CHECK_MODEL` to use another model), from
   the repository root:

   ```sh
   packages/pi-config/skills/css-sustainability/scripts/check.sh
   ```

   It prints the report and exits non-zero on `CHANGES NEEDED`. Fix every
   problem listed under what the pull request introduces; "follow-up" items
   don't fail the check.

3. If CI still fails, read the report comment on the pull request
   (`<!-- css-sustainability-check -->`), fix those points, and look for the
   same pattern elsewhere in your diff before pushing again: each push
   re-reviews the whole diff, so new findings can appear.
