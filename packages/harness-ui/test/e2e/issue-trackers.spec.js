import { captureUi, expect, test } from "./test.js";

// The unit tests cover the tracker forms; this saves a tracker's token on
// the settings page (the fixture's harness-cloud keeps it per session
// cookie), sees /issues use it instead of the server's environment, and
// disconnects it.
test.describe("issue trackers", () => {
  test(
    "saves a tracker's token, uses it for the issues, and disconnects it",
    { tag: "@ui" },
    async ({ page, context }, testInfo) => {
      await context.addCookies([
        { name: "chealt_session", value: `e2e-${testInfo.testId}`, url: "http://localhost:4322" },
      ]);
      await page.goto("/settings");
      const trackers = page.getByRole("region", { name: "Issue trackers" });
      const github = trackers.getByRole("form", { name: "GitHub" });
      await expect(github).toContainText("Connected with the server's settings.");

      await github.getByRole("textbox", { name: "Repositories" }).fill("chealt/pi");
      await github
        .getByLabel("Token (Issues, Pull requests and Checks: Read)")
        .fill("github-wrong");
      await github.getByRole("button", { name: "Save GitHub" }).click();
      await expect(trackers.getByRole("status")).toHaveText("Saved GitHub.");
      await expect(github).toContainText("Connected with your token.");
      await expect(github.getByRole("textbox", { name: "Repositories" })).toHaveValue("chealt/pi");
      // The token isn't sent back: the field stays empty.
      await expect(github.getByLabel("Token (Issues, Pull requests and Checks: Read)")).toHaveValue(
        ""
      );
      await expect(
        github.getByLabel("Token (Issues, Pull requests and Checks: Read)")
      ).toHaveAttribute("placeholder", "Saved. Leave blank to keep it.");
      await captureUi(page, testInfo, "a saved tracker");

      // The browser can't read the tokens through the API proxy.
      const leaked = await page.request.get("/api/v1/issue-sources/credentials");
      expect(leaked.status()).toBe(404);
      expect(await leaked.text()).not.toContain("github-wrong");
      const normalized = await page.request.get("/api/v1/./issue-sources/credentials");
      expect(normalized.status()).toBe(404);
      expect(await normalized.text()).not.toContain("github-wrong");

      // /issues uses the saved token, which GitHub refuses.
      await page.goto("/issues");
      await expect(page.getByRole("alert").filter({ hasText: "GitHub" })).toContainText(
        "Could not load GitHub issues: GitHub answered 401 for chealt/pi"
      );

      // So do the home page's pull requests.
      await page.goto("/");
      await expect(page.getByRole("alert").filter({ hasText: "pull requests" })).toContainText(
        "Could not load GitHub pull requests: GitHub answered 401 for pull requests"
      );

      await page.goto("/settings");
      await github.getByRole("button", { name: "Disconnect GitHub" }).click();
      await expect(trackers.getByRole("status")).toHaveText("Disconnected GitHub.");
      await expect(github).toContainText("Connected with the server's settings.");

      await page.goto("/issues");
      await expect(page.getByRole("alert").filter({ hasText: "GitHub" })).toHaveCount(0);
    }
  );

  test("asks for a token before saving a new tracker", async ({ page, context }, testInfo) => {
    await context.addCookies([
      { name: "chealt_session", value: `e2e-${testInfo.testId}`, url: "http://localhost:4322" },
    ]);
    await page.goto("/settings");
    const linear = page
      .getByRole("region", { name: "Issue trackers" })
      .getByRole("form", { name: "Linear" });
    await expect(linear.getByLabel("API key")).toHaveAttribute("required", "");
  });
});
