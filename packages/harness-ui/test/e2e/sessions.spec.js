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

  test(
    "shows the session information beside the log on wide screens, above it on narrow ones",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1600, height: 900 });
      await page.goto("/");
      await page
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: /Say hello/ })
        .click();
      const info = page.getByRole("complementary", { name: "Session information" });
      await expect(info.getByRole("region", { name: "Artifacts" })).toBeVisible();
      await expect(info.getByRole("group", { name: "Tools" })).toBeVisible();
      await expect(page.getByRole("group", { name: "Tools" })).toHaveCount(1);
      const reply = page.getByText("Hello! The fixture session is ready.");
      const [panel, log] = [await info.boundingBox(), await reply.boundingBox()];
      expect(panel.x).toBeGreaterThan(log.x + log.width - 1);
      // Sticky: still in view after scrolling to the end of the log. A
      // viewport shorter than the page forces it to scroll, so this checks
      // the offset the panel sticks at, not a page that never moved.
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect(info).toBeInViewport();
      await captureUi(page, testInfo, "the session information beside the log");

      await page.setViewportSize({ width: 1600, height: 240 });
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      const sticky = await info.boundingBox();
      expect(sticky.y).toBeGreaterThanOrEqual(0);
      expect(sticky.y + sticky.height).toBeLessThanOrEqual(240);

      await page.setViewportSize({ width: 600, height: 900 });
      await page.reload();
      const [above, below] = [await info.boundingBox(), await reply.boundingBox()];
      expect(above.y + above.height).toBeLessThan(below.y + 1);
    }
  );
});
