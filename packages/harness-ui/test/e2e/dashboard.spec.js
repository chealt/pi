import { captureUi, expect, test } from "./test.js";

// The fixture harness (harness.js) mocks Linear and GitHub with three open
// issues; only ENG-43 has no assignee. Which bucket each item goes to is
// covered by harness-ui-components' dashboard unit tests.

test.describe("dashboard", () => {
  test(
    "shows what needs attention, then issues and pull requests by bucket",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
      const nav = page.getByRole("navigation", { name: "Main" });
      await expect(nav.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");

      const attention = page.getByRole("region", { name: "Needs attention" });
      await expect(attention.getByText("Nothing needs your attention.")).toBeVisible();

      const unassigned = page.getByRole("region", { name: "Unassigned (1)" });
      await expect(unassigned.getByRole("link", { name: "Tidy the docs" })).toHaveAttribute(
        "href",
        "https://linear.app/chealt/issue/ENG-43/tidy-the-docs"
      );
      // Assigned to someone else: not the user's to pick up.
      await expect(page.getByRole("link", { name: "Fix the build" })).toHaveCount(0);
      await expect(
        page
          .getByRole("region", { name: "In progress (0)" })
          .getByText("The harness isn't working on any issue.")
      ).toBeVisible();

      const prs = page.getByRole("region", { name: "Pull requests" });
      await expect(
        prs
          .getByRole("region", { name: "Your PRs with failing checks (0)" })
          .getByText("None of your PRs is failing.")
      ).toBeVisible();
      await captureUi(page, testInfo, "the dashboard");
    }
  );
});
