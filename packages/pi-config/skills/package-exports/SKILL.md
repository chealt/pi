---
name: package-exports
description: Export a package's public API only from its entry file (usually index.js), never through new subpath exports in package.json. Use whenever you add or change an export in a package under packages/, or edit the "exports" field of a package.json.
---

# Package exports

A package's public API is what its entry file (the `"."` export, usually
`index.js`) exports. Keep it that way:

- Export a new function, class or constant by adding it to the package's
  entry file (usually `index.js`), re-exported from the module that defines
  it.
- Don't add a subpath (`"./foo": "./src/foo.js"`) to `exports` in
  `package.json`, even if the package already has some. Every subpath is
  public API that has to stay compatible, and another import path to support.
- For new imports, use the package's entry (`@chealt/harness-core`), not a
  new subpath or a file under `src/`. When the entry doesn't export what you
  need, use the existing subpath (for example `@chealt/harness-sync/signal`)
  rather than adding it to the entry. Leave existing subpath imports as they
  are.
- Tests may import from `../src/...` directly.

Existing subpaths (for example `@chealt/harness-core/manager`) are published
and used, so don't remove them as a side effect. Removing one is a breaking
change for its own pull request.

Before pushing, check `git diff origin/main -- '**/package.json'` adds no
subpath (`"./foo"`) to an `exports` field.
