# pi config

The [pi](https://pi.dev) coding agent's setup for working on this repository,
as a pi package. The repository's `.pi/settings.json` loads it, so pi picks it up
in this project once you trust it (pi asks on the first start here).

## Skills

- **css-sustainability** (`skills/css-sustainability`): what the CSS
  sustainability check on pull requests looks for, as a checklist the agent
  follows when it writes CSS, and `scripts/check.sh`, which runs the same
  check locally before a push.
- **package-exports** (`skills/package-exports`): export a package's public
  API only from its entry file (usually `index.js`), never through new
  subpath exports in `package.json`.
- **documentation-sweep** (`skills/documentation-sweep`): find and update
  every README, doc, site page, comment and help text that a change makes
  stale, before pushing.
- **gh-stack** (`skills/gh-stack`): GitHub's own skill for stacked pull
  requests with the `gh stack` extension (`gh extension install
  github/gh-stack`), vendored from
  [github/gh-stack](https://github.com/github/gh-stack) v0.3.0 as is. Update
  it by copying the new version over it (`gh skill install github/gh-stack
  gh-stack --agent claude-code --scope project` in a scratch repository),
  and bump the `--pin` in the issue agent and PR review workflows, which
  install the extension at the same version.

## Extensions

- **model-fallback** (`extensions/model-fallback`): a virtual model,
  `fallback/auto`, the project's default. It sends each request to the first
  model of the chain in `model-fallback.json` and moves down the chain when
  one hits a rate or usage limit, retrying a limited model after its
  cooldown. When every model is limited, it says so and stops. `/fallback`
  shows the chain and cooldowns, `/fallback reset` clears them.

The chain is the repository's, all through [Radius](https://radius.earendil.com)
(deepseek-v4.1-flash, then Opus 5.5, then GPT 6.2 Sol, then GLM-5.3, then
Mistral Large 4, then Gemini 3.8 Flash): one gateway credential, no
per-provider limits. Radius
must be authenticated (`/login radius`, stored in `~/.pi/agent/auth.json`);
the chain falls through Radius' routing for each model.
`~/.pi/agent/model-fallback.json` overrides it field by field on your
machine, e.g. to swap one link's provider. Credentials stay in
`~/.pi/agent/auth.json`, never here.

- **handoff** (`extensions/handoff`): starts a fresh session for the next
  task. The agent calls its `handoff` tool when a task is done and the next is
  unrelated, with a brief; once it's idle, pi asks to start the new session
  (one key) and sends it the brief. `/handoff [brief]` does it by hand. The
  new session keeps the current model (see keep-model). A bare "continue"
  (or "next", "go on") makes the agent check the pull request once instead
  of sleeping or polling CI: merged, it hands off to the next issue; failed,
  it fixes CI; running, it says so and stops. A short session sends
  less history with each request, so it costs less.

- **keep-model** (`extensions/keep-model`): every new session (`/new` or a
  handoff) keeps the current model (provider and id, so `fallback/auto`
  stays `fallback/auto`) and thinking level instead of falling back to the
  default.

If you had the extension installed personally (`~/.pi/agent/extensions/`),
remove that copy: both would register `fallback/auto`.

## Prompts

- `/resolve-conflicts <pr>`: rebases a pull request onto `main`, keeps both
  sides of shared lists, checks the diff, runs the touched tests, pushes.
- `/ship [issue]`: formats, lints, runs the changed tests, commits, pushes
  and opens the pull request.
- `/next-issue`: picks the next issue by priority and starts on it.
