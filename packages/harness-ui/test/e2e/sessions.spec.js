import { captureUi, expect, test } from "./test.js";

// The harness (harness.js) seeds four sessions: "Say hello", answered by
// the fake model, two earlier ones with only a prompt ("Proofread the
// README", "Add a test for the date parser") and one whose last reply asks
// the user a question ("Support week dates in the parser"), each in its own
// directory.

test.describe("sessions", () => {
  test("lists sessions, with no way to start one", { tag: "@ui" }, async ({ page }) => {
    await page.goto("/sessions");
    const session = page.getByRole("main").getByRole("link", { name: /Say hello/ });
    await expect(session).toBeVisible();
    // Its four replies' token use and cost, from the session list's metadata.
    await expect(session).toContainText("37k in · 1.4k out · $0.04");
    await expect(page.getByText("New session")).toHaveCount(0);
  });

  test(
    "styles the model and thinking pickers like the other controls",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      // On the session page: changing them would change the fixture
      // session's config for the other tests.
      await page.goto("/sessions");
      await page
        .getByRole("main")
        .getByRole("link", { name: /Say hello/ })
        .click();
      const model = page.getByRole("combobox", { name: "Model" });
      const thinking = page.getByRole("combobox", { name: "Thinking" });
      await expect(model).toBeVisible();
      await expect(thinking).toBeVisible();
      await model.scrollIntoViewIfNeeded();
      await captureUi(page, testInfo, "the model and thinking pickers");
    }
  );

  test(
    "shows a session's transcript once, with the live stream connected",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/sessions");
      const sessions = page.getByRole("main");
      // The session's stream, not the session list's (`/sessions/events`).
      const stream = page.waitForRequest((request) =>
        /\/sessions\/[^/]+\/events$/.test(new URL(request.url()).pathname)
      );
      await sessions.getByRole("link", { name: /Say hello/ }).click();
      // Resumes after the entries the server rendered, not from the start.
      const lastEventId = new URL((await stream).url()).searchParams.get("lastEventId");
      expect(lastEventId).not.toBeNull();
      await expect(page.getByText("Hello! The fixture session is ready.")).toHaveCount(1);
      // Above the transcript, the side panel's cards are behind its label.
      await page
        .getByRole("complementary", { name: "Session information" })
        .getByText("Session information")
        .click();
      const artifacts = page.getByRole("region", { name: "Artifacts" });
      await expect(artifacts.getByRole("link", { name: "0123456", exact: true })).toHaveAttribute(
        "href",
        /\/commit\/0123456789abcdef/
      );
      await expect(artifacts.getByRole("link", { name: "#301", exact: true })).toBeVisible();
      await expect(artifacts.getByRole("link", { name: "#325", exact: true })).toBeVisible();
      await expect(
        artifacts.getByRole("link", { name: "created 0123456 (tool call)" })
      ).toBeVisible();
      await expect(
        artifacts.getByRole("link", { name: "pushed 0123456 (tool call)" })
      ).toBeVisible();
      await expect(
        artifacts.getByRole("link", { name: "commented #325 (tool call)" })
      ).toHaveAttribute("href", /#tool-/);
      // Four replies of 9,200 tokens in (8,000 cached), 340 out and $0.0111 each.
      const usage = page.getByRole("region", { name: "Usage" });
      await expect(usage).toContainText("36,800 (32,000 cached)");
      await expect(usage).toContainText("1,360");
      await expect(usage).toContainText("$0.0444");
      const transcript = page
        .getByRole("list")
        .filter({ hasText: "Hello! The fixture session is ready." });
      await expect(
        transcript.getByText("9.2k in · 340 out · $0.01", { exact: true }).first()
      ).toBeVisible();
      await expect(
        transcript.getByText("37k in · 1.4k out · $0.04", { exact: true })
      ).toBeVisible();
      await captureUi(page, testInfo, "the transcript");
    }
  );

  test(
    "collapses the thinking to a header, expanded on click",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      // The component tests cover the preview markup and streaming into both the
      // body and the preview; this shows the block collapsed and open.
      await page.goto("/sessions");
      await page
        .getByRole("main")
        .getByRole("link", { name: /Say hello/ })
        .click();
      const transcript = page
        .getByRole("list")
        .filter({ hasText: "Hello! The fixture session is ready." });
      const header = transcript.getByText("Thinking", { exact: true });
      const body = transcript
        .getByRole("paragraph")
        .filter({ hasText: /I'll read the notes first/ });
      await expect(body).toBeHidden();
      await expect(
        transcript
          .getByText("The user wants a greeting.", { exact: false })
          .filter({ visible: true })
      ).toContainText("The user wants a greeting.");
      await header.scrollIntoViewIfNeeded();
      await captureUi(page, testInfo, "the thinking, collapsed");
      await header.click();
      await expect(body).toBeVisible();
      await expect(body).toHaveText(/I'll read the notes first/);
      await captureUi(page, testInfo, "the thinking, expanded");
    }
  );

  test(
    "shows the session information beside the log on wide screens, above it on narrow ones",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1600, height: 900 });
      await page.goto("/sessions");
      await page
        .getByRole("main")
        .getByRole("link", { name: /Say hello/ })
        .click();
      const info = page.getByRole("complementary", { name: "Session information" });
      await expect(info.getByRole("region", { name: "Artifacts" })).toBeVisible();
      const toolsUsed = info.getByRole("region", { name: "Tools used" });
      await expect(toolsUsed.getByRole("heading", { name: "read" })).toBeVisible();
      // Each call is named with how long it ran (harness.js plans 2 s, 6 s
      // and 1 s); the unit tests cover where the bars sit on tool time.
      await expect(toolsUsed.getByRole("link", { name: "read call 1, 2.0 s" })).toHaveAttribute(
        "href",
        /#tool-/
      );
      await expect(toolsUsed.getByRole("link", { name: "bash call 1, 6.0 s" })).toBeVisible();
      await expect(toolsUsed.getByRole("link", { name: "read call 2, 1.0 s" })).toBeVisible();
      // The tools are collapsed to how many are on; a name opens what it does.
      const tools = info.getByRole("group", { name: "Tools" });
      await expect(tools.getByRole("switch", { name: "read" })).toBeHidden();
      const heading = info.getByText(/^\d+ of \d+ on$/);
      await heading.click();
      await expect(tools.getByRole("switch", { name: "read" })).toBeChecked();
      const about = tools.getByText(/^Read the contents of a file/);
      await expect(about).toBeHidden();
      await tools.getByText("read", { exact: true }).click();
      await expect(about).toBeVisible();
      await heading.click();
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

  test(
    "shows a session waiting for its user on its page",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/sessions/seeded-question");
      await expect(page.getByText("Should it accept ISO weeks like 2026-W05 too?")).toBeVisible();
      const status = page.locator("[data-session-status] .status-label");
      await expect(status).toHaveAttribute("data-status", "waiting");
      await expect(status.locator(":not([hidden])")).toHaveText("Waiting for you");
      // Its reply is Markdown, with highlighted code.
      const reply = page.getByRole("list").filter({ hasText: "The parser reads" });
      await expect(reply.locator("strong")).toHaveText("src/parse.js");
      await expect(reply.getByRole("group", { name: "js" }).locator(".hljs-keyword")).toHaveCount(
        2
      );
      // Above the transcript, the session information is collapsed.
      const info = page.getByRole("complementary", { name: "Session information" });
      await expect(info.getByText(/^\d+ of \d+ on$/)).toBeHidden();
      // Collapsing it shortened the page, which isn't scrolling up.
      await expect(page.getByRole("checkbox", { name: "Follow output" })).toBeChecked();
      // Not pressed: other tests need the session waiting (smoke.test.js does).
      await expect(page.getByRole("button", { name: "Dismiss" })).toBeVisible();
      await captureUi(page, testInfo, "session waiting for its user");
      await info.getByText("Session information").click();
      await expect(info.getByText(/^\d+ of \d+ on$/)).toBeVisible();
    }
  );

  test("lists and filters all sessions", { tag: "@ui" }, async ({ page }, testInfo) => {
    const shot = (caption) => captureUi(page, testInfo, caption, { mask: [page.locator("time")] });
    await page.goto("/sessions");
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Sessions", exact: true })
      .click();
    await expect(page.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();
    const sessions = page.getByRole("main").getByRole("listitem");
    // Newest first, each with its prompt and where it ran.
    await expect(sessions).toHaveText([
      /Say hello.*Finished.*local.*\/tmp\/harness-ui-e2e/,
      /Proofread the README.*Finished.*local.*\/tmp\/harness-ui-e2e\/docs/,
      /Add a test for the date parser.*Finished.*local.*\/tmp\/harness-ui-e2e\/tests/,
      /Support week dates in the parser.*Waiting for you.*local.*\/tmp\/harness-ui-e2e\/parser/,
    ]);
    await expect(page.getByRole("status")).toHaveText("4 of 4 sessions");
    await shot("all sessions");

    const search = page.getByRole("searchbox", { name: "Search" });
    await search.fill("README");
    await search.press("Enter");
    await expect(sessions).toHaveText([/Proofread the README/]);
    await expect(page.getByRole("status")).toHaveText("1 of 4 sessions");

    await search.fill("nothing like this");
    await search.press("Enter");
    await expect(page).toHaveURL(/q=nothing/);
    await expect(page.getByText("No sessions match these filters.")).toBeVisible();
    await shot("no sessions match");

    await page.getByRole("link", { name: "Clear" }).click();
    // A choice applies at once, and keeps the focus.
    await page.getByRole("combobox", { name: "Status" }).selectOption("finished");
    await expect(page).toHaveURL(/\/sessions\?status=finished$/);
    await expect(page.getByRole("combobox", { name: "Status" })).toBeFocused();
    await expect(sessions).toHaveCount(3);
    await shot("sessions filtered by status");
  });

  test("lists the running sessions from the nav", { tag: "@ui" }, async ({ page }, testInfo) => {
    await page.goto("/sessions");
    const nav = page.getByRole("navigation", { name: "Main" });
    await nav.getByRole("link", { name: "Running", exact: true }).click();
    await expect(page).toHaveURL(/\/sessions\/running$/);
    await expect(page.getByRole("heading", { name: "Running sessions" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Running", exact: true })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(nav.getByRole("link", { name: "Sessions", exact: true })).not.toHaveAttribute(
      "aria-current"
    );
    // None of the fixture's sessions is running.
    await expect(page.getByText("No sessions are running.")).toBeVisible();
    await expect(page.getByRole("main").getByRole("listitem")).toHaveCount(0);
    await captureUi(page, testInfo, "no running sessions");

    await nav.getByRole("link", { name: "Sessions", exact: true }).click();
    await expect(page).toHaveURL(/\/sessions$/);
  });
});
