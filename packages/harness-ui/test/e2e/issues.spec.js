import { captureUi, expect, test } from "./test.js";

// The fixture harness (harness.js) also mocks Linear GraphQL, GitHub REST and
// Jira REST with deterministic issues, without calling external services.

test.describe("issues", () => {
  test(
    "lists GitHub, Linear and Jira issues with links to each tracker",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/sessions");
      const nav = page.getByRole("navigation", { name: "Main" });
      await nav.getByRole("link", { name: "Issues", exact: true }).click();
      await expect(page).toHaveURL(/\/issues$/);
      await expect(page.getByRole("heading", { name: "Issues" })).toBeVisible();
      await expect(nav.getByRole("link", { name: "Issues", exact: true })).toHaveAttribute(
        "aria-current",
        "page"
      );
      await expect(page.getByRole("status")).toHaveText("5 issues");

      const linear = page
        .getByRole("main")
        .getByRole("link", { name: "Fix the build", exact: true });
      await expect(linear).toHaveAttribute(
        "href",
        "https://linear.app/chealt/issue/ENG-42/fix-the-build"
      );
      await expect(page.getByText("ENG-42", { exact: true })).toBeVisible();
      const linearIssue = page.getByRole("main").getByRole("article").filter({ hasText: "ENG-42" });
      await expect(linearIssue.getByText("In Progress", { exact: true })).toBeVisible();
      await expect(page.getByText("Engineering · Harness", { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Tidy the docs", exact: true })).toHaveAttribute(
        "href",
        "https://linear.app/chealt/issue/ENG-43/tidy-the-docs"
      );
      await expect(
        page.getByRole("link", {
          name: "Integrate Linear issues into the Issues page",
          exact: true,
        })
      ).toHaveAttribute("href", "https://github.com/chealt/pi/issues/455");
      await expect(
        page.getByRole("link", { name: "Rotate the API keys", exact: true })
      ).toHaveAttribute("href", "http://127.0.0.1:4417/mock/jira/browse/OPS-7");
      await expect(page.getByText("OPS-7", { exact: true })).toBeVisible();
      await expect(page.getByText("Operations", { exact: true })).toBeVisible();
      await expect(page.getByText("A pull request, not an issue")).toHaveCount(0);
      await captureUi(page, testInfo, "the issues list", { mask: [page.locator("time")] });
    }
  );
});
