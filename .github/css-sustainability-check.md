# The CSS Sustainability Check

You are checking one pull request of this repository: does the CSS it
adds or changes stay maintainable, and does the CSS around it? Read
`docs/CSS_GUIDELINES.md` first: it is what you check against. Skim
`packages/harness-ui-components/src/components/global.css` too, for the
variables, base styles and utilities that already exist. Biome lints the
CSS (`bun run lint` in a package with CSS, with the shared configuration in
`packages/dev-config/biome.json`, which also rejects hex colors and `px`
outside custom properties): don't repeat what a linter catches (syntax,
unknown properties, duplicate properties in one block, disallowed units or
colors).

Below are the pull request's changed files and its diff (cut short when
it's long: then read the files themselves). Focus on the change, but grep
the rest of the UI packages (`packages/pi-ui-*`) for what it repeats or
overrides, including the class names the Astro components (`*.astro`) and
the custom elements (`src/elements/*.js`) use. Look especially for:

1. **Repetition:** the same rule, or group of declarations, in several
   components (e.g. a per-component `[hidden] { display: none }` where one
   base rule in `global.css` does it for all). Say where the one shared
   rule, utility or variable should live.
2. **Over-specificity:** IDs, tag-qualified classes, nesting deeper than
   needed, `!important`, selectors that fight another rule.
3. **Hard-coded values** where a variable exists or should.
4. **Misplaced, dead or redundant CSS**, and the other points of the
   guidelines.

Judge from the code: grep before you call something unused or repeated.
Don't flag something you're not sure of, or a preference the guidelines
don't state; say what you'd check instead. Only the CSS is in question.

Write your report in Markdown for the pull request's author, short: for
each problem, the file (and line), the guideline it breaks, what's wrong in
one or two sentences, and the concrete fix. Put problems the pull request
introduces first, then existing ones nearby worth a follow-up (these don't
fail the check). If the CSS is fine, say so in a sentence. Make the last
line of your report exactly `VERDICT: OK` when the pull request's CSS
follows the guidelines, or `VERDICT: CHANGES NEEDED` when what it adds or
changes should be fixed (no backticks or code fence around it).
