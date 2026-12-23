import { captureUi, expect, test } from "./test.js";

// The unit tests cover the runner presentation helpers; this checks the
// page's wiring to harness-cloud's runner listing (the fixture's
// GET /v1/runners): an online device with its presence, and a disabled one
// with its reason.
test.describe("runners", () => {
  test(
    "lists continuation targets with presence and disabled reasons",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/");
      await page
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: "Runners" })
        .click();
      await expect(page).toHaveURL(/\/runners$/);
      await expect(page.getByRole("heading", { name: "Runners", level: 1 })).toBeVisible();

      const items = page.getByRole("list", { name: "Runners" }).getByRole("listitem");

      const laptop = items.filter({ hasText: "Work laptop" });
      await expect(laptop).toContainText("Available");
      await expect(laptop).toContainText("Device: ada-laptop.");
      await expect(laptop).toContainText("Last seen 4 Jan 2026, 08:59.");

      const desktop = items.filter({ hasText: "Home desktop" });
      await expect(desktop).toContainText("Disabled");
      await expect(desktop).toContainText("The device's daemon stopped.");

      await expect(items.filter({ hasText: "CI runner" })).toContainText(
        "GitHub Actions: chealt/pi · harness-runner.yml."
      );
      await captureUi(page, testInfo, "the runners page");
    }
  );

  test(
    "registers a hosted Cloudflare runner, refuses a bad URL and removes it",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/runners");
      // The fixture keeps each session's added runners apart, so this test
      // gets its own instead of sharing the seeded list with the read-only
      // test running beside it (and a fresh one on a retry).
      await page.context().addCookies([
        {
          name: "chealt_session",
          value: `runners-add-${testInfo.retry}`,
          url: new URL("/", page.url()).href,
        },
      ]);
      const add = page.getByRole("form", { name: "Add a Cloudflare runner" });
      await add.getByRole("textbox", { name: "Name" }).fill("Edge runner");
      await add.getByRole("textbox", { name: "Worker URL" }).fill("http://runner.example.dev");
      await add.getByLabel("Worker token").fill("worker-token");
      await add.getByRole("button", { name: "Add runner" }).click();
      await expect(page.getByRole("alert")).toHaveText(
        "expected config { url } with an https Worker URL"
      );
      await captureUi(page, testInfo, "a refused Worker URL");

      const retry = page.getByRole("form", { name: "Add a Cloudflare runner" });
      await retry.getByRole("textbox", { name: "Name" }).fill("Edge runner");
      await retry.getByRole("textbox", { name: "Worker URL" }).fill("https://runner.example.dev");
      await retry.getByLabel("Worker token").fill("worker-token");
      await retry.getByRole("button", { name: "Add runner" }).click();
      await expect(page.getByRole("status")).toContainText("Added “Edge runner”.");
      await expect(page.getByRole("status")).toContainText("HARNESS_RUNNER_TOKEN");
      await expect(page.getByRole("status")).toContainText("runner-token-cloudflare");
      await expect(page.getByRole("alert")).toBeHidden();
      const edge = page
        .getByRole("list", { name: "Runners" })
        .getByRole("listitem")
        .filter({ hasText: "Edge runner" });
      await expect(edge).toContainText("Cloudflare Worker: runner.example.dev.");
      await expect(edge).toContainText("Available");
      await captureUi(page, testInfo, "the added runner and its token");

      await edge.getByRole("button", { name: "Remove Edge runner" }).click();
      await expect(page.getByRole("listitem").filter({ hasText: "Edge runner" })).toHaveCount(0);
    }
  );
});
