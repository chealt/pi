import { captureUi, expect, test } from "./test.js";

// The harness (harness.js) seeds one session: "Say hello", answered by the
// fake model.

test.describe("sessions", () => {
  test("lists the sessions next to the new session form", { tag: "@ui" }, async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "New session" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Say hello/ })).toBeVisible();
  });

  test(
    "shows a session's transcript once, with the live stream connected",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/");
      const sessions = page.getByRole("navigation", { name: "Main" });
      await sessions.getByRole("link", { name: /Say hello/ }).click();
      // Once: the live stream resumes after the entries the server rendered.
      await expect(page.getByText("Hello! The fixture session is ready.")).toHaveCount(1);
      await captureUi(page, testInfo, "the transcript");
    }
  );
});
