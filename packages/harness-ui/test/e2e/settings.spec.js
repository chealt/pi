import { captureUi, expect, test } from "./test.js";

// The unit tests cover languageOf and the theme functions; this walks through
// the settings page's wiring: saving the language and choosing a theme.
test.describe("settings", () => {
  test("changes the language and color theme", { tag: "@ui" }, async ({ page }, testInfo) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await captureUi(page, testInfo, "the settings page");

    await page.getByRole("combobox", { name: "Interface language" }).selectOption("en");
    await page.getByRole("button", { name: "Save language" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("combobox", { name: "Interface language" })).toHaveValue("en");

    await expect(page.getByRole("radio", { name: "System" })).toBeChecked();
    await page.getByRole("radio", { name: "Light" }).check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.getByRole("radio", { name: "Dark" }).check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.reload();
    await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
    await page.getByRole("radio", { name: "System" }).check();
    await expect(page.getByRole("radio", { name: "System" })).toBeChecked();
    await expect(page.locator("html")).not.toHaveAttribute("data-theme");
  });
});
