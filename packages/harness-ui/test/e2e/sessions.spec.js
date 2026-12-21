import { captureUi, expect, test } from "./test.js";

// The harness (harness.js) seeds one session: "Say hello", answered by the
// fake model.

test.describe("sessions", () => {
  test("lists the sessions next to the new session form", { tag: "@ui" }, async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "New session" })).toBeVisible();
    await expect(page.getByRole("main").getByRole("link", { name: /Say hello/ })).toBeVisible();
  });

  test(
    "shows a session's transcript once, with the live stream connected",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/");
      const sessions = page.getByRole("navigation", { name: "Main" });
      const stream = page.waitForRequest((request) =>
        new URL(request.url()).pathname.endsWith("/events")
      );
      await sessions.getByRole("link", { name: /Say hello/ }).click();
      // Resumes after the entries the server rendered, not from the start.
      const lastEventId = new URL((await stream).url()).searchParams.get("lastEventId");
      expect(lastEventId).not.toBeNull();
      await expect(page.getByText("Hello! The fixture session is ready.")).toHaveCount(1);
      const artifacts = page.getByRole("region", { name: "Artifacts" });
      await expect(artifacts.getByRole("link", { name: "0123456" })).toHaveAttribute(
        "href",
        /\/commit\/0123456789abcdef/
      );
      await expect(artifacts.getByRole("link", { name: "#301" })).toBeVisible();
      await expect(artifacts.getByRole("link", { name: "#325" })).toBeVisible();
      await captureUi(page, testInfo, "the transcript");
    }
  );
});
