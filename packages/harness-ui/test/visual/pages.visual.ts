import { type Page, expect, test } from "@playwright/test";

// Snapshots of the key pages. The fixture harness seeds one session, whose
// title in the session list is its start time, so that is masked.

const masks = (page: Page) => [page.locator("li.session .title")];

test("sessions list", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveScreenshot("sessions-list.png", { fullPage: true, mask: masks(page) });
});

test("session view", async ({ page }) => {
  await page.goto("/");
  await page.locator('a[href^="/sessions/"]').first().click();
  // Once: the live stream resumes after the rendered entries.
  await expect(page.getByText("The fixture session is ready.")).toHaveCount(1);
  await expect(page).toHaveScreenshot("session-view.png", { fullPage: true, mask: masks(page) });
});
