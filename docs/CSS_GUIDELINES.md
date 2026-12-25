# CSS Guidelines

How to write CSS in this repository so it stays easy to change: little
repetition, low specificity, values from variables. They follow common
industry practice (MDN's and web.dev's guidance on the cascade and
specificity, CUBE CSS's "global first, then compose" approach, and the
rules of the [Stylelint standard config][stylelint]) adapted to this code
base.

Biome lints the CSS with the shared configuration in
`packages/dev-config/biome.json` (`bun run lint` in a package that has
CSS). In component CSS (`src/components/**/*.css`) it rejects hex colors
and, through `@chealt/biome-plugin-css-units`, `px` outside custom property
definitions. The [CSS sustainability check][check] reviews every pull
request that changes CSS against these guidelines.

[stylelint]: https://github.com/stylelint/stylelint-config-standard
[check]: ../.github/css-sustainability-check.md

## Where Styles Go

- **Component styles** live next to the component, in its own `.css` file
  (co-located, e.g. `PromptInput.astro` and `PromptInput.css`), and style
  only that component's classes. The component imports its CSS in its
  frontmatter.
- **`packages/harness-ui-components/src/components/global.css`** holds only
  what every component shares: the CSS variables (design tokens), base
  styles for elements and attributes, and utilities. No component styles.
  Every component imports it, so a page gets it once.
- A rule two or more components need goes in `global.css` once (a base
  style, a utility or a variable), or into a shared component (like
  `Status.astro`); don't copy it. Don't move a single component's styles
  there in anticipation: a utility in `global.css` needs at least two
  consumers.

## Themes

The UI supports a light and a dark theme. Setting `data-theme="light"` or
`data-theme="dark"` on `<html>` picks one; no attribute means "follow the
system".

- Define every color token once in `global.css` with both values, using
  `light-dark(light, dark)`. `color-scheme` on `:root` picks the value, so
  components never need theme-specific selectors.
- Use semantic tokens in components (`--color-surface`,
  `--color-text`, `--color-error`) so both themes work without extra
  CSS.
- Write colors as `oklch()` (or another function), not hex.

```css
:root {
  --color-surface: light-dark(oklch(100% 0 0), oklch(21% 0.04 265));
}
```

## Variables for All Values

- Take colors, spacing, font sizes and weights, radii, borders, durations
  and z-indexes from the variables in `global.css`
  (`var(--spacing-md)`, not `1rem`). Add a variable when a value is used
  twice or carries meaning; don't add one per component. A local variable
  takes its value from a token too (`--track-block-size: var(--spacing-md)`),
  not a new literal.
- Keep each derived value in one place: if a wide page width is a column
  plus a panel plus a gap, derive it with `calc()` from tokens instead of
  repeating the sum (or the same number under a second name) in another
  package.
- Keep z-indexes to a scale in `global.css` (`--z-sticky`,
  `--z-overlay`, …), so layers don't escalate to `z-index: 9999`.
- Use relative units: `rem` for sizes and type, so the user's font size is
  respected. `px` is only for hairlines such as borders, and only in a
  variable (`--border-width: 1px`).

```css
/* ❌ Bad */
.card {
  padding: 12px;
  color: #475569;
}

/* ✅ Good */
.card {
  padding: var(--spacing-sm);
  color: var(--color-text-muted);
}
```

## Class Names

Don't use BEM (`block__element--modifier`). Combine short class names
instead:

- **Block**: the component's root element gets a descriptive, unique class,
  e.g. `.session-list` or `.tool-call`. For a custom element, put the class
  on the element (`<pi-session-list class="session-list">`). Use a semantic
  tag where one fits (`<header>`, `<aside>`, `<form>`), but style the class,
  not the tag: all CSS is global, so `header { }` would style every header
  on the page.
- **Children**: short classes such as `.title`, `.name` or `.status`,
  styled only through nesting under the block.
- **Modifiers**: extra classes on the same element, such as `.user`,
  `.small` or `.active`, styled only in combination (`&.user`). Never style
  a modifier on its own. When a component customizes a utility, style it in
  combination (`&.tight` under `.stack`, or `.stack.tight`),
  not as a standalone block. State the elements toggle (`[aria-current]`,
  `[aria-busy]`, `[data-status]`) is styled the same way, nested under the
  block.
- Don't give a modifier the same name as another component's block class
  (e.g. a modifier called `status-label` would pick up the `Status`
  component's styles).

```astro
<pi-session-list class="session-list">
  <ul class="list">
    <li class="item"><span class="title">Fix the build</span></li>
  </ul>
</pi-session-list>
```

```css
.session-list {
  .title {
    font-weight: var(--font-weight-bold);
  }

  .item {
    &.active {
      border-color: var(--color-accent);
    }
  }
}
```

```css
/* ❌ Bad - BEM */
.session-list__title {
}
.message--user {
}
```

## Keep Specificity Low

- Style classes, not IDs or tags (all CSS is global), and don't qualify a
  class with a tag (`div.card`).

- Nest one level under the component's block where possible; never chain
  more than needed to reach the element.

  ```css
  /* ❌ Bad */
  .transcript .messages .message .blocks .text {
  }

  /* ✅ Good */
  .transcript {
    .text {
    }
  }
  ```

- Don't win with `!important` or a longer selector: fix the rule that
  loses. `!important` is only for base rules and utilities that must beat
  every component (like `[hidden]`), with a `biome-ignore` saying why.

- Wrap a shared base selector in `:where()` to keep its specificity at
  zero when components should override it easily.

- Don't override a shared rule or utility by redeclaring the same property
  at equal specificity (`.index-card .group` vs `.session-tools .group`,
  `.chip` vs `.status-label`): whichever stylesheet loads last wins. Use the
  utility's variable hook (e.g. `--stack-gap`, `--row-align`, `--chip-border`)
  or lower the shared rule's specificity.

- Don't style all children from a wrapper with `> *` when that also catches
  a shared block that sets the same property or variable: `.docs > *`
  overrides `.section-head`'s `--stack-gap` and `max-inline-size` at equal
  specificity. Scope the rule to your own child classes, exclude shared
  blocks, or lower its specificity with `:where()`.

- Keep state rules winning where users expect: a hover rule must not
  out-specify `[aria-current="page"]`, and a component `box-shadow` must not
  hide the shared `:focus-visible` ring. Extend the shared `:focus-visible`,
  `:disabled` or `[hidden]` rule to a new element instead of repeating or
  fighting it (checkboxes and radios keep the ring on their label).

- Compose utilities instead of fighting them: adjust a utility through its
  variables, and don't combine two utilities whose declarations conflict
  (`.card` and `.plain` leave `.card`'s border dead) or drop a utility
  class whose style is still needed.

## Don't Repeat Yourself

- The same declarations in several components belong in one place: a base
  rule, a utility class or a shared component. When you add a utility for a
  repeated pattern, remove every copy it replaces and add the utility class
  to that markup, not only the new consumer.
- Use the utility classes for common one-off patterns (`.visually-hidden`)
  rather than a new class with one declaration.
- Merge media queries for the same breakpoint in a file, and don't restate
  in a modifier what the block already sets.

## No Dead or Redundant CSS

- Delete the rules of classes no markup uses any more, in the pull request
  that removes the markup. Remove class names from the markup when their
  rules are deleted, and check every class in changed markup is styled.
- Don't restate the browser's default (`display: block` on a `div`) or what
  a base rule already sets, and don't override a declaration on the next
  line. Extend the shared base rule instead of repeating its declarations.
- Use a longhand when you mean one side (`margin-block-start`), not a
  shorthand that also resets the others.

## Layout and Robustness

- Space items with flex or grid and `gap`, rather than margins on each
  child.
- Avoid fixed heights and widths for content; use `min-` and `max-` sizes,
  so longer translations and larger font sizes fit. Don't fix a control's
  `block-size` when `min-block-size` and padding/line-height can align it.
- Reset browser defaults that break layout: a `<fieldset>` has a default
  inline margin and `min-inline-size`, so when it is a layout container set
  `margin: 0` and `min-inline-size: 0`.
- Changing a color token or a tinted label (`.chip`, `.soft-label`, the
  status colors) can lower WCAG contrast in one theme; check both light and
  dark with `bun run --cwd packages/harness-ui test:e2e`.
- Prefer logical properties (`margin-inline`, `padding-block`,
  `inset-inline-start`) to physical ones.
- Write mobile first: base styles for small screens, `min-width` media
  queries (or container queries) for larger ones.
- Respect `prefers-reduced-motion` in animations and transitions, and style
  `:focus-visible` instead of removing outlines.
