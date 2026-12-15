# Testing Guidelines

How to write tests in this repository so they give confidence without
being slow or brittle. They follow the
[Testing Library guiding principles][principles]: the more your tests
resemble the way the code is used, the more confidence they give you.

[principles]: https://testing-library.com/docs/guiding-principles

There are three kinds of tests:

- **Unit tests** (`test/*.test.js` in each package, run by the package's
  `bun run test`) cover logic, modules and APIs, in milliseconds.
- **End-to-end tests** ([Playwright](https://playwright.dev/) specs,
  `*.spec.js`) check the UI **from the user's point of view**: what a user
  can find, read and do on the page, and what the UI sends to the harness.
- **Visual tests** ([Playwright](https://playwright.dev/) specs,
  `*.visual.ts` in `packages/harness-ui/test/visual/`, run with
  `bun run --cwd packages/harness-ui test:visual`) compare screenshots of
  key pages against a fixture harness with deterministic data.

## 🚨 Rules

**✅ DO find elements by their accessible role, name, label or text.**

**❌ NEVER use CSS selectors, XPath or test IDs to find elements in
end-to-end tests.**

**❌ NEVER wrap queries in one-line helper functions. Write them inline.**

**❌ NEVER use loops in specs. Write each step and assertion out.**

**❌ NEVER check layout or visual appearance in end-to-end tests.**

**❌ NEVER call real external services from tests.**

## Finding Elements

Users (and screen readers) find elements by their role and accessible name,
not by class names or DOM structure. Query them the same way.

### Query Priority

Use the first query in this list that works:

1. `getByRole` - for almost everything: buttons, links, headings, regions,
   lists, form controls and dialogs. Use the `name` option and state options
   such as `expanded`, `checked`, `pressed`, `selected` or `current`.
2. `getByLabel` - form fields, by their `<label>`.
3. `getByPlaceholder` - only when a field has no label.
4. `getByText` - non-interactive content, such as a paragraph or list item.
5. `getByAltText` - images.
6. `getByTitle` - only if nothing above works.

### Not Allowed

- `page.locator()` with a CSS selector or XPath, e.g. `.session-list`,
  `pi-transcript` or `//button`
- `getByTestId` and `data-testid` attributes
- `querySelector` or other DOM lookups inside `page.evaluate()`

### Scope with Landmarks, Not Selectors

To narrow a search, chain queries from a landmark or another named element:

```javascript
// ✅ Good
const sessions = page.getByRole("navigation", { name: "Sessions" });
await sessions.getByRole("button", { name: /Fix the build/ }).click();

const prompt = page.getByRole("form", { name: "Prompt" });
await prompt.getByRole("button", { name: "Send" }).click();

// ❌ Bad
await page.locator(".session-list .item").first().click();
await page.locator(".prompt-input .send").click();
```

### Check State Through Accessibility

```javascript
// ✅ Good
const session = page.getByRole("button", { name: /Fix the build/ });
await expect(session).toHaveAttribute("aria-current", "true");
await expect(page.getByRole("button", { name: "Abort" })).toBeVisible();

// ❌ Bad
await expect(page.locator(".session-list .item.active")).toBeVisible();
await expect(page.locator(".abort")).not.toHaveAttribute("hidden");
```

### Write Queries Inline

Write each query in the test that uses it. Don't wrap queries in one-line
helper functions, even if several tests use the same query.

```javascript
// ❌ Bad
const sendButton = (page) => page.getByRole("button", { name: "Send" });
const sessionButton = (page, name) =>
  page
    .getByRole("navigation", { name: "Sessions" })
    .getByRole("button", { name });

await sessionButton(page, "Fix the build").click();
await sendButton(page).click();

// ✅ Good
const sessions = page.getByRole("navigation", { name: "Sessions" });
await sessions.getByRole("button", { name: "Fix the build" }).click();
await page.getByRole("button", { name: "Send" }).click();
```

The query is what makes a test readable: its role and name say what the user
sees. A helper hides that behind a name you have to look up, and it can
quietly drift from what it finds.

What's fine:

- Storing a locator in a local variable inside one test, when that test uses
  it several times, e.g. `const sessions = page.getByRole("navigation", …)`
- Constants for test data, such as a session title used in several
  assertions
- Helpers that aren't queries, such as setting up a faked service or
  reading what it recorded

### No Loops

Don't loop in a spec: no `for`, `forEach` or `map` over test data to run
steps or assertions. Write each one out, even if they repeat.

```javascript
// ❌ Bad
for (const [field, value] of [
  ["Model", "faux/model"],
  ["Thinking", "high"],
]) {
  await page.getByLabel(field).selectOption(value);
}

// ✅ Good
await page.getByLabel("Model").selectOption("faux/model");
await page.getByLabel("Thinking").selectOption("high");
```

A spec reads as what the user does, step by step. A loop makes you work out
the steps from a table. When it fails, its line points at the loop, not the
step that broke. To check a list, assert all of it in one go, e.g.
`await expect(items).toHaveText(["read", "bash"])`.

The same goes for unit tests: write the cases out, and use `test.each` only
for a real table of inputs and outputs, such as the boundaries of a
validation rule.

### If an Element Can't Be Found

Fix the markup, not the test. If a query by role, label or text doesn't work,
the element is probably not accessible either. For example:

- Give a region or panel a name with `aria-label` or `aria-labelledby`.
- Connect form fields to a `<label>`.
- Give icon-only buttons an `aria-label`.
- Use semantic elements (`<button>`, `<nav>`, `<aside>`, headings) instead of
  generic `<div>`s.

## What Gets an End-to-End Test

End-to-end tests are slow: each starts a browser and the app. Keep them for
the critical paths a user takes, and the wiring between the page's parts
(a prompt reaches the harness, the transcript streams the run, a reload
restores the session). Test the rules underneath with unit tests, which run
in milliseconds:

- **Logic is a unit test.** How a config is validated, how a session is
  resumed, how events are replayed after a reconnect: test the function,
  with every case and boundary, not through the UI. If the logic is inside
  a component, move it into a module first and test that module.
- **Inject dependencies, don't replace globals.** Code takes what it talks
  to as options (a `SessionStore`, `fetch`, `EventSource`, a model
  runtime), and a unit test passes a fake, such as `MemorySessionStore`,
  instead of replacing `globalThis.fetch`.
- **One flow, not one test per step.** Testing a feature end to end means
  one test that walks through it (create a session, send a prompt, see the
  answer stream, reload), not a test per step with the same setup each
  time. Separate tests only for separate starting points (a new session, an
  interrupted one, a failing API).
- **No variants of the same path.** Several models or tools that take the
  same code path: test one end to end, the rest in a unit test if at all.
- **No looks.** See [No Visual Checks](#no-visual-checks).

When you add an end-to-end test, say in a comment what the unit tests cover
instead.

## No Visual Checks

End-to-end tests must not check how the page looks or where things are.
Don't use:

- `boundingBox()`, `getBoundingClientRect()`, element sizes or offsets
- `getComputedStyle()` or `toHaveCSS()`
- `toBeInViewport()` to check layout
- Screenshot comparisons (`toHaveScreenshot()`, `toMatchSnapshot()` on images)
- Class names as a stand-in for state (e.g. `toHaveClass("active")`)

These checks break whenever the design changes, depend on fonts, browser
version and screen size, and don't show that a feature works.

What's fine:

- `toBeVisible()` and `toBeHidden()`, which check whether the user can
  perceive an element at all
- State exposed to assistive technology: `expanded`, `checked`, `disabled`,
  `selected`, `current`, `busy` and so on

Review visual changes by hand as well: a pull request that changes the UI
shows it in screenshots, in both the light and the dark theme.

The visual suite is the place for screenshots: `*.visual.ts` in
`packages/harness-ui/test/visual/`, run with
`bun run --cwd packages/harness-ui test:visual`. It compares key pages
at a fixed viewport, with deterministic fixture data and animations off.
Its snapshots stay out of git; baselines come from main's CI run. It
catches unintended appearance changes, but it is not a substitute for an
end-to-end test.

## External Services

Tests never call real external services: no model provider, no GitHub, no
Cloudflare. They need no API keys or network access and always get the same
data.

- Models are replaced by pi's faux provider
  (`@earendil-works/pi-ai/providers/faux`), which answers with scripted
  messages and tool calls.
- Storage uses an in-memory or temporary store (`MemorySessionStore`, a
  SQLite file in a temporary directory), removed after the test.
- End-to-end tests run the UI against a harness server backed by those
  fakes, not a deployed one.

Reading what a fake recorded (the requests it got, the entries in the
store) is allowed: it checks what the code asked the service to do.

## Running Tests

```bash
bun run test                                  # every package's unit tests
bun run --cwd packages/harness-server test    # one package
bun run --cwd packages/harness-ui test:visual # visual snapshots
```

Run the tests of the packages you changed before pushing; CI runs the
tests of the changed packages on the pull request.
