import { captureUi, expect, test } from "./test.js";

// The unit tests cover originRunner and continuation; this walks through
// the session page's split Continue button against the fixture's
// harness-cloud runners and jobs: "seeded-docs" was pushed by the "Work
// laptop" device, so the main button continues there, and the picker lists
// every runner, the unavailable ones disabled with their reason.
test.describe("continue", () => {
  test(
    "continues a session on its origin and lists the other runners with reasons",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/sessions/seeded-docs");
      // The fixture keeps each session's jobs apart, so this test gets its
      // own instead of sharing the seeded list with a retry.
      await page.context().addCookies([
        {
          name: "chealt_session",
          value: `continue-${testInfo.retry}`,
          url: new URL("/", page.url()).href,
        },
      ]);
      await page.reload();
      const control = page.getByRole("list", { name: "Continue" });
      const origin = control.getByRole("button", { name: "Continue on Work laptop" });
      await expect(origin).toBeEnabled();

      await control.getByText("Continue elsewhere").click();
      const picker = control.getByRole("list", { name: "Continue on" });
      await expect(picker.getByRole("button", { name: "CI runner" })).toBeEnabled();
      await expect(picker.getByRole("listitem").filter({ hasText: "Hosted Worker" })).toContainText(
        "Cloudflare Worker: worker.example.dev · no filesystem or git tools"
      );
      const desktop = picker.getByRole("button", { name: "Home desktop" });
      await expect(desktop).toBeDisabled();
      await expect(desktop).toHaveAccessibleDescription(/^The device's daemon stopped\. /);
      await expect(picker.getByRole("button", { name: "CI runner" })).toHaveAccessibleDescription(
        "2 uncommitted files on readme won't be carried over; commit and push them first."
      );
      // The laptop, where the session ran, still has the files.
      await expect(picker.getByRole("button", { name: "Work laptop" })).toHaveAccessibleDescription(
        ""
      );
      await page.getByRole("textbox", { name: "Prompt" }).fill("Now check the links");
      await captureUi(page, testInfo, "the target picker open");

      await origin.click();
      await expect(page).toHaveURL(/\/sessions\/seeded-docs$/);
      await expect(control).toContainText("Continuing on Work laptop: queued.");
      const jobs = await page.request.get("/api/v1/jobs?sessionId=seeded-docs");
      expect(await jobs.json()).toMatchObject([{ prompt: "Now check the links" }]);
      // The session holds its lease until the job ends: nothing else can continue it.
      const held = control.getByRole("button", { name: "Continue on Work laptop" });
      await expect(held).toBeDisabled();
      await expect(held).toHaveAccessibleDescription("Wait for the open continuation to end.");
      await captureUi(page, testInfo, "continuing on the origin");
    }
  );

  test("a local session has no origin runner but can continue elsewhere", async ({ page }) => {
    await page.goto("/sessions/seeded-question");
    const control = page.getByRole("list", { name: "Continue" });
    const origin = control.getByRole("button", { name: "Continue on origin" });
    await expect(origin).toBeDisabled();
    await expect(origin).toHaveAccessibleDescription(
      "The session's origin isn't one of your runners."
    );
    await control.getByText("Continue elsewhere").click();
    await expect(
      control.getByRole("list", { name: "Continue on" }).getByRole("button", { name: "CI runner" })
    ).toBeEnabled();
  });
});
