import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { captureUi, expect, test } from "./test.js";

// The fixture harness (harness.js) mocks GitHub, Linear and Jira with five
// open issues. The tokens belong to "atikenny" on GitHub and Ada on Linear
// and Jira: #455 and ENG-42 are assigned to them, ENG-43 to nobody, OPS-7 to
// Grace. Which bucket each item goes to is covered by harness-ui-components'
// dashboard unit tests. The seeded session recorded #301, which is still
// open: in progress. A PR requesting atikenny's review closes #455: for
// their review. The dashboard's Linear query also finds ten unassigned
// backlog issues, so Unassigned has more than the ten it shows, and the Jira
// one finds OPS-12, in review and assigned to Ada (for their review), and
// OPS-15, unassigned.

const ISSUE_ENV = [
  "GITHUB_TOKEN",
  "GITHUB_REPOSITORY",
  "GITHUB_API_URL",
  "LINEAR_API_KEY",
  "LINEAR_TEAM",
  "LINEAR_PROJECT",
  "LINEAR_API_URL",
  "JIRA_BASE_URL",
  "JIRA_EMAIL",
  "JIRA_API_TOKEN",
  "JIRA_JQL",
  "JIRA_PROJECT",
  "BITBUCKET_EMAIL",
  "BITBUCKET_API_TOKEN",
  "BITBUCKET_REPOSITORY",
  "BITBUCKET_API_URL",
];

// An unused port, so a retry after a lost race gets another.
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

// A second app instance with only the issue sources of `sources` (none by
// default), from the build the fixture preview already made.
const startApp = async (sources = {}) => {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env };
  for (const name of ISSUE_ENV) {
    delete env[name];
  }
  const child = spawn("bun", ["dist/server/entry.mjs"], {
    cwd: join(import.meta.dirname, "../.."),
    env: {
      ...env,
      HOST: "127.0.0.1",
      PORT: String(port),
      HARNESS_URL: "http://127.0.0.1:4417",
      HARNESS_TOKEN: "e2e",
      ...sources,
    },
    stdio: "ignore",
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) {
      break;
    }
    try {
      const response = await fetch(url);
      if (response.ok) {
        return { url, child };
      }
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill();
  throw new Error("The app did not start");
};

test.describe("dashboard", () => {
  test(
    "shows what needs attention, then issues and pull requests by bucket",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
      const nav = page.getByRole("navigation", { name: "Main" });
      await expect(nav.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");

      // Failing default branches first (the CI mock), then the user's
      // failing PRs, then the seeded session whose agent asked a question.
      const attention = page.getByRole("region", { name: "Needs attention" });
      await expect(attention.getByRole("listitem").getByRole("link")).toHaveText([
        "chealt/pi main",
        "Pull request 458",
        "Support week dates in the parser",
      ]);
      const branch = attention.getByRole("listitem").first();
      await expect(branch.getByRole("link")).toHaveAttribute(
        "href",
        "https://github.com/chealt/pi/actions/runs/903"
      );
      await expect(branch.getByText("Failing for 3 hours")).toBeVisible();
      await expect(
        attention.getByRole("listitem").nth(1).getByText("Checks failing for 2 hours")
      ).toBeVisible();
      await expect(
        attention
          .getByRole("listitem")
          .nth(2)
          .getByText(/^Waiting for \d+ days$/)
      ).toBeVisible();
      await expect(attention.getByText("Waiting for your answer")).toBeVisible();
      await expect(
        attention.getByRole("link", { name: "Support week dates in the parser" })
      ).toHaveAttribute("href", "/sessions/seeded-question");

      const unassigned = page.getByRole("region", { name: "Unassigned (12)" });
      await expect(unassigned.getByRole("link", { name: "Tidy the docs" })).toHaveAttribute(
        "href",
        "https://linear.app/chealt/issue/ENG-43/tidy-the-docs"
      );
      await expect(unassigned.getByRole("article")).toHaveCount(10);
      const showAll = unassigned.getByRole("link", { name: "Show all 12 (Unassigned)" });
      await expect(showAll).toHaveAttribute("href", "/issues?bucket=unassigned");
      const assigned = page.getByRole("region", { name: "Assigned to you (1)" });
      await expect(assigned.getByRole("link")).toHaveText(["Fix the build"]);
      await expect(unassigned.getByRole("link", { name: "Archive old runbooks" })).toHaveAttribute(
        "href",
        /\/mock\/jira\/browse\/OPS-15$/
      );
      const review = page.getByRole("region", { name: "For your review (2)" });
      await expect(
        review.getByRole("link", { name: "Integrate Linear issues into the Issues page" })
      ).toHaveAttribute("href", "https://github.com/chealt/pi/issues/455");
      // Jira: assigned to the user in an "In Review" status.
      await expect(review.getByRole("link", { name: "Review the rollout plan" })).toHaveAttribute(
        "href",
        /\/mock\/jira\/browse\/OPS-12$/
      );
      // Assigned to someone else: not the user's to pick up.
      await expect(page.getByRole("link", { name: "Rotate the API keys" })).toHaveCount(0);
      const inProgress = page.getByRole("region", { name: "In progress (1)" });
      await expect(
        inProgress.getByRole("link", { name: "Detect session artifacts" })
      ).toHaveAttribute("href", "https://github.com/chealt/pi/issues/301");
      // The session that worked on it.
      await expect(
        inProgress.getByRole("list", { name: "Sessions" }).getByRole("link")
      ).toHaveAttribute("href", /^\/sessions\/[^/]+$/);

      // GitHub's pull requests (the GraphQL mock): the user's with failing
      // checks, the seeded session's (#325) and one requesting their review.
      const prs = page.getByRole("region", { name: "Pull requests" });
      const failing = prs.getByRole("region", { name: "Your PRs with failing checks (1)" });
      await expect(failing.getByRole("link", { name: "Pull request 458" })).toHaveAttribute(
        "href",
        "https://github.com/chealt/pi/pull/458"
      );
      await expect(failing.getByText("Checks failing")).toBeVisible();
      await expect(failing.getByText("Review required")).toBeVisible();
      await expect(failing.getByText("chealt/pi#458", { exact: true })).toBeVisible();
      const open = prs.getByRole("region", { name: "Your open PRs (1)" });
      await expect(open.getByRole("link", { name: "Pull request 325" })).toHaveAttribute(
        "href",
        "https://github.com/chealt/pi/pull/325"
      );
      await expect(open.getByText("Checks pending")).toBeVisible();
      await expect(open.getByText("Approved")).toBeVisible();
      await expect(
        open.getByRole("list", { name: "Sessions" }).getByRole("link").first()
      ).toHaveAttribute("href", /^\/sessions\/[^/]+$/);
      await expect(
        prs
          .getByRole("region", { name: "For your review (1)" })
          .getByRole("link", { name: "Pull request 460" })
      ).toHaveAttribute("href", "https://github.com/chealt/pi/pull/460");
      // Ages grow with the real clock.
      await captureUi(page, testInfo, "the dashboard", { mask: [page.locator("time")] });

      await showAll.click();
      await expect(page).toHaveURL(/\/issues\?bucket=unassigned$/);
      await expect(
        page.getByRole("heading", { name: "Issues: Unassigned", level: 1 })
      ).toBeVisible();
      await expect(page.getByRole("status")).toHaveText("12 issues");
      await expect(page.getByRole("link", { name: "Backlog item 10" })).toBeVisible();
      await captureUi(page, testInfo, "all unassigned issues", {
        mask: [page.locator("time")],
      });
    }
  );

  test("lists every pull request of a bucket", { tag: "@ui" }, async ({ page }, testInfo) => {
    await page.goto("/pulls?bucket=failing");
    await expect(
      page.getByRole("heading", { name: "Pull requests: Your PRs with failing checks", level: 1 })
    ).toBeVisible();
    await expect(page.getByRole("status")).toHaveText("1 pull request");
    await expect(page.getByRole("link", { name: "Pull request 458" })).toHaveAttribute(
      "href",
      "https://github.com/chealt/pi/pull/458"
    );
    await captureUi(page, testInfo, "all failing pull requests", {
      mask: [page.locator("time")],
    });

    await page.goto("/pulls?bucket=nope");
    await expect(page).toHaveURL(/\/pulls$/);
  });

  test("lists all of the user's pull requests", { tag: "@ui" }, async ({ page }, testInfo) => {
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Pull requests" })
      .click();
    await expect(page.getByRole("heading", { name: "Pull requests", level: 1 })).toBeVisible();
    await expect(page.getByRole("status")).toHaveText("3 pull requests");
    await expect(
      page
        .getByRole("region", { name: "For your review (1)" })
        .getByRole("link", { name: "Pull request 460" })
    ).toBeVisible();
    await captureUi(page, testInfo, "all pull requests", { mask: [page.locator("time")] });
  });

  test(
    "shows issues and PRs from sessions and how to connect an issue tracker",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      const { url, child } = await startApp();
      try {
        await page.goto(url);
        const setup = page.getByRole("region", { name: "Connect an issue tracker" });
        const githubTile = setup
          .getByRole("listitem")
          .filter({ has: page.getByRole("heading", { name: "GitHub" }) });
        await expect(githubTile.getByText("Not connected")).toBeVisible();
        // The fixture's harness-cloud has a GitHub App: one click, no token.
        const connect = githubTile.getByRole("button", { name: "Connect GitHub" });
        await expect(connect).toBeVisible();
        await expect(setup.getByText("GITHUB_TOKEN")).toHaveCount(0);
        const linearTile = setup
          .getByRole("listitem")
          .filter({ has: page.getByRole("heading", { name: "Linear" }) });
        await expect(linearTile.getByText("Not connected")).toBeVisible();
        await expect(linearTile.getByRole("link", { name: "Set up Linear" })).toHaveAttribute(
          "href",
          "https://harness.chealt.com/docs/issue-sources#linear"
        );
        const jiraTile = setup
          .getByRole("listitem")
          .filter({ has: page.getByRole("heading", { name: "Jira" }) });
        await expect(jiraTile.getByText("Not connected")).toBeVisible();
        await expect(jiraTile.getByRole("link", { name: "Set up Jira" })).toHaveAttribute(
          "href",
          "https://harness.chealt.com/docs/issue-sources#jira"
        );
        // The variables are secondary: revealed per tracker.
        const variable = setup.getByText("LINEAR_API_KEY");
        await expect(variable).toBeHidden();
        await setup.getByText("Server variables").first().click();
        await expect(variable).toBeVisible();
        await expect(
          setup.getByRole("link", { name: "How to connect an issue tracker" })
        ).toHaveAttribute("href", "https://harness.chealt.com/docs/issue-sources");
        // Sessions come from the harness, not the issue sources: the seeded
        // session waiting for an answer still needs attention.
        const attention = page.getByRole("region", { name: "Needs attention" });
        await expect(
          attention.getByRole("link", { name: "Support week dates in the parser" })
        ).toBeVisible();
        // Even without a tracker token, the seeded session's issue and PR
        // come from its artifacts.
        const issues = page.getByRole("region", { name: "Issues", exact: true });
        const inProgress = issues.getByRole("region", { name: "In progress (1)" });
        await expect(inProgress.getByRole("link", { name: "chealt/pi#301" })).toHaveAttribute(
          "href",
          "https://github.com/chealt/pi/issues/301"
        );
        for (const [name, text] of [
          ["For your review (0)", "No issues wait for your review."],
          ["Assigned to you (0)", "No other issues are assigned to you."],
          ["Unassigned (0)", "No open issues without an assignee."],
        ]) {
          await expect(issues.getByRole("region", { name }).getByText(text)).toBeVisible();
        }
        const prs = page.getByRole("region", { name: "Pull requests" });
        const open = prs.getByRole("region", { name: "Your open PRs (1)" });
        await expect(open.getByRole("link", { name: "chealt/pi#325" })).toHaveAttribute(
          "href",
          "https://github.com/chealt/pi/pull/325"
        );
        for (const [name, text] of [
          ["Your PRs with failing checks (0)", "None of your PRs is failing."],
          ["For your review (0)", "No PRs wait for your review."],
          ["Waiting for a manual step (0)", "No PRs wait for a manual step."],
        ]) {
          await expect(prs.getByRole("region", { name }).getByText(text)).toBeVisible();
        }
        await captureUi(page, testInfo, "the dashboard without trackers");
        await page.goto(`${url}/issues`);
        await expect(
          page.getByRole("region", { name: "Connect an issue tracker" }).getByRole("listitem")
        ).not.toHaveCount(0);
        await expect(page.getByRole("link", { name: "chealt/pi#301" })).toHaveAttribute(
          "href",
          "https://github.com/chealt/pi/issues/301"
        );
        await captureUi(page, testInfo, "the issues page without trackers");
        await page.goto(`${url}/pulls`);
        await expect(page.getByRole("link", { name: "chealt/pi#325" })).toHaveAttribute(
          "href",
          "https://github.com/chealt/pi/pull/325"
        );
        await captureUi(page, testInfo, "the pull requests page without trackers");

        // issue-trackers.spec.js covers the rest of the connection.
        await page.goto(url);
        await connect.click();
        await expect(page.getByRole("link", { name: "Authorize" })).toBeVisible();
      } finally {
        child.kill();
      }
    }
  );

  test(
    "shows Bitbucket pull requests and a failing main branch",
    { tag: "@ui" },
    async ({ page }, testInfo) => {
      const { url, child } = await startApp({
        BITBUCKET_EMAIL: "ada@example.com",
        BITBUCKET_API_TOKEN: "bitbucket-e2e",
        BITBUCKET_REPOSITORY: "acme/shop",
        BITBUCKET_API_URL: "http://127.0.0.1:4417/mock/bitbucket",
      });
      try {
        await page.goto(url);
        const attention = page.getByRole("region", { name: "Needs attention" });
        await expect(attention.getByRole("listitem").getByRole("link")).toHaveText([
          "acme/shop main",
          "Speed up the checkout",
          "Support week dates in the parser",
        ]);
        await expect(attention.getByRole("link", { name: "acme/shop main" })).toHaveAttribute(
          "href",
          "https://bitbucket.org/acme/shop/pipelines/results/81"
        );
        const prs = page.getByRole("region", { name: "Pull requests" });
        const failing = prs.getByRole("region", { name: "Your PRs with failing checks (1)" });
        await expect(failing.getByRole("link", { name: "Speed up the checkout" })).toHaveAttribute(
          "href",
          "https://bitbucket.org/acme/shop/pull-requests/1"
        );
        // Also lists the seeded sessions' GitHub PRs.
        const open = prs.getByRole("region", { name: /^Your open PRs/ });
        await expect(open.getByRole("link", { name: "Show the delivery date" })).toBeVisible();
        await expect(open.getByText("Checks passing")).toBeVisible();
        const review = prs.getByRole("region", { name: "For your review (1)" });
        await expect(review.getByRole("link", { name: "Validate the address form" })).toBeVisible();
        await expect(review.getByText("Checks pending")).toBeVisible();
        await captureUi(page, testInfo, "the dashboard with Bitbucket", {
          mask: [page.locator("time")],
        });

        // Bitbucket has no issues to list, so the page still offers a tracker.
        await page.goto(`${url}/issues`);
        await expect(page.getByRole("region", { name: "Connect an issue tracker" })).toBeVisible();
      } finally {
        child.kill();
      }
    }
  );

  // The unit tests cover the refresh timer, session-change coalescing and
  // failed or redirected responses; this walks through a changed source
  // reaching the dashboard without a reload.
  test("updates when a source changes, without a reload", async ({ page }) => {
    // GitHub only, through the live mock: PR 470's checks fail until the
    // test makes them pass.
    const mock = "http://127.0.0.1:4417/mock/live";
    await fetch(`${mock}/checks`, { method: "POST", body: "FAILURE" });
    const { url, child } = await startApp({
      GITHUB_TOKEN: "github-e2e",
      GITHUB_REPOSITORY: "chealt/pi",
      GITHUB_API_URL: `${mock}/github`,
    });
    try {
      await page.clock.install();
      await page.goto(url);
      const prs = page.getByRole("region", { name: "Pull requests" });
      const attention = page.getByRole("region", { name: "Needs attention" });
      await expect(
        prs
          .getByRole("region", { name: "Your PRs with failing checks (1)" })
          .getByRole("link", { name: "Make the dashboard live" })
      ).toBeVisible();
      await expect(attention.getByRole("link", { name: "Make the dashboard live" })).toBeVisible();

      await fetch(`${mock}/checks`, { method: "POST", body: "SUCCESS" });
      // The dashboard refetches every minute while the page is visible.
      // The seeded session's PR (#325) isn't shown: this GitHub has no such PR.
      await page.clock.runFor(60_000);
      await expect(
        prs
          .getByRole("region", { name: "Your open PRs (1)" })
          .getByRole("link", { name: "Make the dashboard live" })
      ).toBeVisible();
      await expect(
        prs.getByRole("region", { name: "Your PRs with failing checks (0)" })
      ).toBeVisible();
      await expect(attention.getByRole("link", { name: "Make the dashboard live" })).toHaveCount(0);
    } finally {
      child.kill();
      await fetch(`${mock}/checks`, { method: "POST", body: "FAILURE" });
    }
  });
});
