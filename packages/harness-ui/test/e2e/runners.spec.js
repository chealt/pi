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
      await expect(items).toHaveCount(3);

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
});
