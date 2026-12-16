import { bindings, defineConfig } from "@cloudflare/config/public";

/**
 * The `chealt-harness-ui` Worker, built by `bun run build:cloudflare` and
 * deployed by the `deploy` job of `.github/workflows/harness-ui.yml`. It reads sessions
 * from harness-cloud through the `HARNESS` service binding, as the user
 * signed in with harness-cloud's cookie on this origin, and serves CI's
 * Playwright reports from R2.
 */
export default defineConfig({
  worker: {
    name: "chealt-harness-ui",
    compatibilityDate: "2026-05-01",
    workersDev: true,
    env: {
      HARNESS: bindings.worker({ worker: "chealt-harness-cloud" }),
      // The base of the harness client's URLs; requests go through HARNESS.
      HARNESS_URL: bindings.text("https://chealt-harness-cloud.chealt.workers.dev"),
      // CI's Playwright reports (scripts/publish-test-report.js), under
      // reports/, served to signed-in users at /reports/{run}-{attempt}/.
      REPORTS: bindings.r2({ name: "chealt-harness-ui-visual-baseline" }),
    },
  },
});
