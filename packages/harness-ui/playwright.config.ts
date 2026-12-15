import { defineConfig, devices } from "@playwright/test";

// Visual snapshot tests (`bun run test:visual`): the app is built with the
// Node adapter and served by `astro preview`, in front of a fixture harness
// with one seeded session. Snapshots are not committed: baselines come from
// main's CI run (see test/visual/README.md).

const harnessPort = 4417;
const appPort = 4421;

export default defineConfig({
  testDir: "test/visual",
  // Not *.test.* or *.spec.*, so `bun test` leaves these alone.
  testMatch: "**/*.visual.ts",
  snapshotPathTemplate: "test/visual/__snapshots__/{testFilePath}/{arg}{ext}",
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  expect: {
    toHaveScreenshot: { animations: "disabled", caret: "hide", maxDiffPixelRatio: 0.001 },
  },
  use: {
    baseURL: `http://127.0.0.1:${appPort}`,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    colorScheme: "light",
    locale: "en-GB",
    timezoneId: "UTC",
    reducedMotion: "reduce",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: [
    {
      command: "bun test/visual/fixture-server.js",
      env: { HARNESS_FIXTURE_PORT: String(harnessPort) },
      port: harnessPort,
      reuseExistingServer: false,
    },
    {
      command: `astro build && astro preview --host 127.0.0.1 --port ${appPort}`,
      env: {
        HARNESS_UI_ADAPTER: "node",
        HARNESS_URL: `http://127.0.0.1:${harnessPort}`,
        HARNESS_TOKEN: "visual",
      },
      url: `http://127.0.0.1:${appPort}/`,
      timeout: 180_000,
      reuseExistingServer: false,
    },
  ],
});
