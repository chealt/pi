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
      const github = trackers.getByRole("group", { name: "GitHub", exact: true });
      await expect(github).toContainText("Connected with the server's settings.");
      await github.getByText("Use an access token instead").click();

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

  test(
    "connects GitHub with one button, and picks repositories on GitHub",
    { tag: "@ui" },
    async ({ page, context }, testInfo) => {
      await context.addCookies([
        { name: "chealt_session", value: `e2e-${testInfo.testId}`, url: "http://localhost:4322" },
      ]);
      await page.goto("/settings");
      const trackers = page.getByRole("region", { name: "Issue trackers" });
      const github = trackers.getByRole("group", { name: "GitHub", exact: true });
      await captureUi(page, testInfo, "connect GitHub");

      // Cancelling on GitHub comes back with nothing changed.
      await github.getByRole("button", { name: "Connect GitHub" }).click();
      await page.getByRole("link", { name: "Cancel" }).click();
      await expect(trackers.getByRole("alert")).toContainText("cancelled");
      await expect(github).toContainText("Connected with the server's settings.");

      // Not installed yet: from the authorization straight to the picker.
      await github.getByRole("button", { name: "Connect GitHub" }).click();
      await page.getByRole("link", { name: "Authorize" }).click();
      await page.getByRole("link", { name: "Install" }).click();
      await expect(trackers.getByRole("status")).toHaveText("Connected GitHub.");
      await expect(github).toContainText("the repositories you picked on GitHub");
      await expect(
        github.getByRole("link", { name: "Change repositories on GitHub" })
      ).toHaveAttribute("href", /\/apps\/harness-e2e\/installations\/new$/);
      await captureUi(page, testInfo, "GitHub connected");

      await page.goto("/issues");
      await expect(page.getByText("chealt/pi#301").first()).toBeVisible();
      await expect(page.getByRole("alert").filter({ hasText: "GitHub" })).toHaveCount(0);

      // Connecting again, with the app installed, comes straight back.
      await page.goto("/settings");
      await github.getByRole("button", { name: "Disconnect GitHub" }).click();
      await expect(trackers.getByRole("status")).toHaveText("Disconnected GitHub.");
      await github.getByRole("button", { name: "Connect GitHub" }).click();
      await page.getByRole("link", { name: "Authorize" }).click();
      await expect(trackers.getByRole("status")).toHaveText("Connected GitHub.");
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
