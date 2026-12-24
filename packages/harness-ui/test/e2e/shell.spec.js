import { captureUi, expect, test } from "./test.js";

// The side nav every page has: its live counts, collapsing it to icons on
// wide screens and opening it over the page on small ones.
test.describe("the side nav", () => {
  test("counts the sessions that wait for the user and lists them", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    const link = nav.getByRole("link", { name: "Waiting for you" });
    await expect(link).toContainText("1");
    await link.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Waiting for you");
    await expect(nav.getByRole("link", { name: "Waiting for you" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(
      page.getByRole("main").getByRole("link", { name: /Support week dates/ })
    ).toBeVisible();
  });

  test("collapses to icons and stays that way", { tag: "@ui" }, async ({ page }, testInfo) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    const toggle = page.getByRole("button", { name: "Toggle navigation" });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(nav.getByText("Sessions")).toBeHidden();
    await page.goto("/settings");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await captureUi(page, testInfo, "the collapsed nav");
    await nav.locator('a[href="/sessions"]').click();
    await expect(page).toHaveURL(/\/sessions$/);
  });

  test("opens over the page on a phone", { tag: "@ui" }, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/sessions");
    const nav = page.getByRole("navigation", { name: "Main" });
    const toggle = page.getByRole("button", { name: "Toggle navigation" });
    await expect(nav).toBeHidden();
    await toggle.click();
    await expect(nav.getByRole("link", { name: "Settings" })).toBeVisible();
    await captureUi(page, testInfo, "the nav on a phone");
    await page.keyboard.press("Escape");
    await expect(nav).toBeHidden();
    await expect(toggle).toBeFocused();
    await toggle.click();
    await page.mouse.click(380, 600);
    await expect(nav).toBeHidden();
  });

  test("shows a page for an address without one", { tag: "@ui" }, async ({ page }, testInfo) => {
    const response = await page.goto("/nope");
    expect(response.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await captureUi(page, testInfo, "page not found");
    await page.getByRole("main").getByRole("link", { name: "Go to Home" }).click();
    await expect(page).toHaveURL(/\/$/);
  });
});
