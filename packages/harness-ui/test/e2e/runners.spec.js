import { captureUi, expect, test } from "./test.js";

// The unit tests cover the runner presentation helpers; this checks the
// page's wiring to harness-cloud's runner listing (a real harness-cloud in
// the fixture, test/e2e/cloud.js): an online device with its presence, and
// a disabled one with its reason.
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

      const laptop = items.filter({ hasText: "Work laptop" });
      await expect(laptop.getByText("Available", { exact: true })).toBeVisible();
      await expect(laptop).toContainText("Device: ada-laptop.");
      await expect(laptop).toContainText("Last seen 4 Jan 2026, 08:59.");

      const desktop = items.filter({ hasText: "Home desktop" });
      await expect(desktop.getByText("Disabled", { exact: true })).toBeVisible();
      await expect(desktop).toContainText("The device's daemon stopped.");

      await expect(items.filter({ hasText: "CI runner" })).toContainText(
        "GitHub Actions: chealt/pi · harness-runner.yml."
      );
      await captureUi(page, testInfo, "the runners page");
    }
  );

  test(
    "registers a hosted Cloudflare runner, refuses a bad URL and removes it",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/runners");
      // The fixture keeps each session's added runners apart, so this test
      // gets its own instead of sharing the seeded list with the read-only
      // test running beside it (and a fresh one on a retry).
      await page.context().addCookies([
        {
          name: "chealt_session",
          value: `runners-add-${testInfo.retry}`,
          url: new URL("/", page.url()).href,
        },
      ]);
      const add = page.getByRole("form", { name: "Add a Cloudflare runner" });
      await add.getByRole("textbox", { name: "Name" }).fill("Edge runner");
      await add.getByRole("textbox", { name: "Worker URL" }).fill("http://runner.example.dev");
      await add.getByLabel("Worker token").fill("worker-token");
      await add.getByRole("button", { name: "Add runner" }).click();
      await expect(page.getByRole("alert")).toHaveText(
        "expected config { url } with an https Worker URL"
      );
      await captureUi(page, testInfo, "a refused Worker URL");

      const retry = page.getByRole("form", { name: "Add a Cloudflare runner" });
      await retry.getByRole("textbox", { name: "Name" }).fill("Edge runner");
      await retry.getByRole("textbox", { name: "Worker URL" }).fill("https://runner.example.dev");
      await retry.getByLabel("Worker token").fill("worker-token");
      await retry.getByRole("button", { name: "Add runner" }).click();
      await expect(page.getByRole("status")).toContainText("Added “Edge runner”.");
      await expect(page.getByRole("status")).toContainText("HARNESS_RUNNER_TOKEN");
      // harness-cloud's own token, a new one each time.
      const token = page.getByRole("status").locator("code").last();
      await expect(token).toHaveText(/^\S{20,}$/);
      await expect(page.getByRole("alert")).toBeHidden();
      const edge = page
        .getByRole("list", { name: "Runners" })
        .getByRole("listitem")
        .filter({ hasText: "Edge runner" });
      await expect(edge).toContainText("Cloudflare Worker: runner.example.dev.");
      await expect(edge.getByText("Available", { exact: true })).toBeVisible();
      await captureUi(page, testInfo, "the added runner and its token", { mask: [token] });

      await edge.getByRole("button", { name: "Remove Edge runner" }).click();
      await expect(page.getByRole("listitem").filter({ hasText: "Edge runner" })).toHaveCount(0);
    }
  );

  test(
    "adds a GitHub runner with the workflow to commit, and replaces its token",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/runners");
      await page.context().addCookies([
        {
          name: "chealt_session",
          value: `runners-github-${testInfo.retry}`,
          url: new URL("/", page.url()).href,
        },
      ]);
      const add = page.getByRole("form", { name: "Add a GitHub Actions runner" });
      await expect(add.getByRole("textbox", { name: "Workflow" })).toHaveValue(
        "chealt-continue.yml"
      );
      await add.getByRole("textbox", { name: "Name" }).fill("Docs CI");
      await add.getByRole("textbox", { name: "Repository" }).fill("chealt/docs");
      await add.getByLabel(/^Personal access token/).fill("github_pat_first");
      await add.getByRole("button", { name: "Add runner" }).click();

      const added = page.getByRole("status").filter({ hasText: "Added “Docs CI”." });
      await expect(added).toContainText("CHEALT_SYNC_TOKEN");
      await added.getByText("Commit this as .github/workflows/chealt-continue.yml").click();
      await expect(added.getByText("workflow_dispatch:")).toBeVisible();
      await expect(added.getByRole("button", { name: "Copy" })).toBeVisible();

      const docs = page
        .getByRole("list", { name: "Runners" })
        .getByRole("listitem")
        .filter({ hasText: "Docs CI" });
      await expect(docs).toContainText("Access token ending in irst.");
      await docs.getByText("Replace token").click();
      await docs.getByLabel("New token").fill("github_pat_second");
      // harness-cloud's own token, a new one each time.
      const token = added.getByText(/^chs_/);
      await captureUi(page, testInfo, "the workflow of an added runner", { mask: [token] });
      await docs.getByRole("button", { name: "Save token" }).click();
      await expect(page.getByRole("status")).toHaveText("Replaced the token of “Docs CI”.");
      await expect(docs).toContainText("Access token ending in cond.");
      await docs.scrollIntoViewIfNeeded();
      await captureUi(page, testInfo, "the replaced token");
    }
  );

  test(
    "connects GitHub, and adds and switches runners without a token",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/runners");
      await page.context().addCookies([
        {
          name: "chealt_session",
          value: `runners-connect-${testInfo.retry}`,
          url: new URL("/", page.url()).href,
        },
      ]);
      await page.reload();
      await page.getByRole("button", { name: "Connect GitHub" }).click();
      await page.getByRole("link", { name: "Cancel" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "cancelled" })).toBeVisible();

      // Not installed yet: from the authorization straight to the picker.
      await page.getByRole("button", { name: "Connect GitHub" }).click();
      await page.getByRole("link", { name: "Authorize" }).click();
      await page.getByRole("link", { name: "Install" }).click();
      await expect(page.getByRole("status")).toHaveText("Connected GitHub.");
      await expect(
        page.getByRole("link", { name: "Change repositories on GitHub" })
      ).toHaveAttribute("href", /\/apps\/harness-runner-e2e\/installations\/new$/);

      const add = page.getByRole("form", { name: "Add a GitHub Actions runner" });
      await expect(add.getByLabel(/^Personal access token/)).toHaveCount(0);
      await add.getByRole("textbox", { name: "Name" }).fill("Docs CI");
      await add.getByRole("combobox", { name: "Repository" }).selectOption("chealt/docs");
      await add.scrollIntoViewIfNeeded();
      await captureUi(page, testInfo, "a repository picked from the GitHub connection");
      await add.getByRole("button", { name: "Add runner" }).click();
      const added = page.getByRole("status").filter({ hasText: "Added “Docs CI”." });
      await expect(added).toContainText(
        "Stored its token as the CHEALT_SYNC_TOKEN secret of chealt/docs."
      );
      await expect(added.getByText(/^chs_/)).toHaveCount(0);
      await expect(
        added.getByRole("link", { name: "the pull request that adds its workflow" })
      ).toHaveAttribute("href", "https://github.com/chealt/docs/pull/7");
      const items = page.getByRole("list", { name: "Runners" }).getByRole("listitem");
      const docs = items.filter({ hasText: "Docs CI" });
      await expect(docs).toContainText("Uses your GitHub connection.");
      await expect(docs).toContainText("Merge the pull request that adds its workflow.");
      await captureUi(page, testInfo, "a runner on the GitHub connection");

      // A runner with a pasted token moves over, keeping its own API token.
      await page.getByRole("button", { name: "Use GitHub connection for CI runner" }).click();
      await expect(page.getByRole("status")).toHaveText(
        "“CI runner” now uses your GitHub connection."
      );

      await page.getByRole("button", { name: "Disconnect GitHub" }).click();
      await expect(page.getByRole("status")).toHaveText("Disconnected GitHub.");
      await expect(docs.getByText("Disabled", { exact: true })).toBeVisible();
      await expect(docs).toContainText("GitHub is not connected");
    }
  );

  test("shows a device turning disabled when its heartbeat lapses, without a reload", async ({
    page,
    request,
  }, testInfo) => {
    // Its own harness-cloud, so the lapsed heartbeat doesn't show up in the
    // read-only test's screenshot of the same page.
    await page.goto("/runners");
    const session = `heartbeat-${testInfo.retry}`;
    await page.context().addCookies([
      {
        name: "chealt_session",
        value: session,
        url: new URL("/", page.url()).href,
      },
    ]);
    // harness-cloud (test/e2e/cloud.js) decides availability from the
    // device daemon's presence reports.
    const device = (action) =>
      request.post(`http://127.0.0.1:4417/mock/devices/build-box/${action}`, {
        headers: { cookie: `chealt_session=${session}` },
      });
    expect((await device("heartbeat")).ok()).toBe(true);
    await page.reload();
    const buildBox = page
      .getByRole("list", { name: "Runners" })
      .getByRole("listitem")
      .filter({ hasText: "Build box" });
    await expect(buildBox.getByText("Available", { exact: true })).toBeVisible();

    // The daemon's last report is now older than the presence TTL. The
    // page refreshes when shown again (and every 10 seconds while shown).
    expect((await device("lapse")).ok()).toBe(true);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

    await expect(buildBox.getByText("Disabled", { exact: true })).toBeVisible();
    await expect(buildBox).toContainText("The device is offline or asleep.");
    await expect(buildBox.getByRole("button", { name: "Remove Build box" })).toBeVisible();

    // It comes back once the daemon reports again.
    expect((await device("heartbeat")).ok()).toBe(true);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(buildBox.getByText("Available", { exact: true })).toBeVisible();
  });
});
