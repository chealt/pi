import { defineConfig, devices } from "@playwright/test";

// After chealt/ev-maps' packages/app/playwright.config.js.

const PORT = 4322;
const HARNESS_PORT = 4417;

export default defineConfig({
  // The specs, with the fixture harness and the extended test
  // (test/e2e/test.js). Not *.test.js: `bun test` runs those, and bunfig.toml
  // keeps it out of this directory.
  testDir: "test/e2e",
  testMatch: "**/*.spec.js",
  // The @ui tests' screenshots compared with main's (captureUi, #227).
  snapshotPathTemplate: `${import.meta.dirname}/visual-baseline/{arg}{ext}`,
  expect: {
    toHaveScreenshot: {
      // Anti-aliasing and font rendering may move a few pixels: not a change.
      maxDiffPixelRatio: 0.002,
      animations: "disabled",
      caret: "hide",
    },
  },
  // Each test on its own, not each file. No test depends on another's
  // state.
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // A worker per core in CI, where nothing else runs; half of them (the
  // default) elsewhere.
  workers: process.env.CI ? "100%" : undefined,
  // In CI, also the blob report, which the workflow's report job turns into
  // the HTML report the visual review reads (scripts/visual-review.js).
  reporter: process.env.CI ? [["github"], ["blob"]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    // Dates are formatted in en-GB and UTC on the server either way.
    locale: "en-GB",
    timezoneId: "UTC",
    // No animations, so a test can act as soon as something shows, as a
    // user's next click would.
    reducedMotion: "reduce",
    // CI keeps a video of every test and a trace of every failed attempt;
    // both are attached to the HTML report artifact.
    trace: process.env.CI ? "retain-on-failure" : "on-first-retry",
    video: process.env.CI ? "on" : "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      // A harness with a fake model and one seeded session (test/e2e/harness.js).
      command: "bun test/e2e/harness.js",
      port: HARNESS_PORT,
      reuseExistingServer: !process.env.CI,
      env: { HARNESS_E2E_PORT: String(HARNESS_PORT) },
    },
    {
      // The Node adapter's build, which runs under Bun like in production.
      command: `astro build && astro preview --host localhost --port ${PORT}`,
      url: `http://localhost:${PORT}`,
      timeout: 180_000,
      reuseExistingServer: !process.env.CI,
      env: {
        HARNESS_UI_ADAPTER: "node",
        HARNESS_URL: `http://127.0.0.1:${HARNESS_PORT}`,
        HARNESS_TOKEN: "e2e",
        GITHUB_TOKEN: "github-e2e",
        GITHUB_REPOSITORY: "chealt/pi",
        GITHUB_API_URL: `http://127.0.0.1:${HARNESS_PORT}/mock/github`,
        LINEAR_API_KEY: "linear-e2e",
        LINEAR_API_URL: `http://127.0.0.1:${HARNESS_PORT}/mock/linear`,
        LINEAR_TEAM: "ENG",
        LINEAR_PROJECT: "Harness",
        JIRA_BASE_URL: `http://127.0.0.1:${HARNESS_PORT}/mock/jira`,
        JIRA_EMAIL: "ada@example.com",
        JIRA_API_TOKEN: "jira-e2e",
        JIRA_PROJECT: "OPS",
      },
    },
  ],
});
