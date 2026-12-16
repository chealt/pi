import { describe, expect, test } from "bun:test";
import {
  commentMarkdown,
  imageName,
  reportTests,
  review,
  reviewStatus,
  visualChanges,
} from "../scripts/visual-review.js";

const attachment = (name) => ({ name, path: `/results/${name}`, contentType: "image/png" });

// Playwright's JSON report: a file's suite, a describe, and its tests.
const report = {
  suites: [
    {
      title: "sessions.spec.js",
      specs: [],
      suites: [
        {
          title: "sessions",
          specs: [
            {
              title: "lists the sessions",
              id: "abc-list",
              tests: [
                {
                  annotations: [],
                  results: [
                    { annotations: [], attachments: [] },
                    {
                      annotations: [
                        { type: "visual-change", description: "changed: list.png" },
                        { type: "visual-change", description: "new: list-dark.png" },
                      ],
                      attachments: [
                        { name: "ui", contentType: "image/png" },
                        attachment("list-expected.png"),
                        attachment("list-actual.png"),
                        attachment("list-diff.png"),
                        attachment("list-dark-actual.png"),
                      ],
                    },
                  ],
                },
              ],
            },
            {
              title: "shows a transcript",
              tests: [{ annotations: [], results: [{ annotations: [], attachments: [] }] }],
            },
          ],
        },
      ],
    },
  ],
};

describe("visualChanges", () => {
  test("lists the last attempt's changes with their images", () => {
    expect(visualChanges(reportTests(report))).toEqual([
      {
        test: "sessions › lists the sessions",
        testId: "abc-list",
        change: "changed",
        screenshot: "list.png",
        images: {
          expected: "/results/list-expected.png",
          actual: "/results/list-actual.png",
          diff: "/results/list-diff.png",
        },
      },
      {
        test: "sessions › lists the sessions",
        testId: "abc-list",
        change: "new",
        screenshot: "list-dark.png",
        images: { actual: "/results/list-dark-actual.png" },
      },
    ]);
  });

  // Playwright cuts an attachment's name to 60 characters (with a hash),
  // while the annotation has the screenshot's full name.
  test("pairs a long screenshot's attachments in order", () => {
    const screenshot =
      "shows-a-session-s-transcript-once-with-the-live-stream-connected-the-transcript.png";
    const trimmed = "shows-a-session-s-transcri-7ae91-onnected-the-transcript";
    const dark = screenshot.replace(/\.png$/, "-dark.png");
    const longReport = {
      suites: [
        {
          title: "sessions.spec.js",
          specs: [
            {
              title: "shows a transcript",
              tests: [
                {
                  annotations: [],
                  results: [
                    {
                      annotations: [
                        { type: "visual-change", description: `changed: ${screenshot}` },
                        { type: "visual-change", description: `new: ${dark}` },
                      ],
                      attachments: [
                        attachment(`${trimmed}-expected.png`),
                        attachment(`${trimmed}-actual.png`),
                        attachment(`${trimmed}-diff.png`),
                        attachment(`${dark.replace(/\.png$/, "")}-actual.png`),
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    expect(visualChanges(reportTests(longReport))).toEqual([
      {
        test: "shows a transcript",
        change: "changed",
        screenshot,
        images: {
          expected: `/results/${trimmed}-expected.png`,
          actual: `/results/${trimmed}-actual.png`,
          diff: `/results/${trimmed}-diff.png`,
        },
      },
      {
        test: "shows a transcript",
        change: "new",
        screenshot: dark,
        images: { actual: `/results/${dark.replace(/\.png$/, "")}-actual.png` },
      },
    ]);
  });
});

describe("reviewStatus", () => {
  test("passes without changes", () => {
    expect(reviewStatus([]).state).toBe("success");
  });

  test("waits with changes, counting them", () => {
    const changes = visualChanges(reportTests(report));
    expect(reviewStatus(changes)).toEqual({
      state: "pending",
      description: "1 changed, 1 new: review the visual changes",
    });
  });

  test("passes approved changes", () => {
    const changes = visualChanges(reportTests(report));
    expect(reviewStatus(changes, true)).toEqual({
      state: "success",
      description: "1 changed, 1 new: approved (visual-approved)",
    });
  });
});

describe("commentMarkdown", () => {
  test("shows main's and the pull request's screenshots", () => {
    const changes = visualChanges(reportTests(report));
    const markdown = commentMarkdown(
      changes,
      (change, kind) => `https://r2/${imageName(change, kind)}`,
      "https://run"
    );
    expect(markdown).toStartWith("<!-- visual-review -->");
    expect(markdown).toContain('<img src="https://r2/list-expected.png" alt="main" width="400">');
    expect(markdown).toContain("### New: `list-dark.png`");
    expect(markdown).toContain("[Playwright report](https://run)");
    // Each test links to itself in the report.
    expect(markdown).toContain("[sessions › lists the sessions](https://run#?testId=abc-list)");
    expect(markdown).toContain("adds the `visual-approved` label");
  });

  test("records the approval", () => {
    const changes = visualChanges(reportTests(report));
    expect(commentMarkdown(changes, () => "", "https://run", true)).toContain(
      "**Approved** with the `visual-approved` label"
    );
  });

  test("says when nothing changes anymore", () => {
    expect(commentMarkdown([], () => "", "https://run")).toContain("No visual changes");
  });
});

describe("review", () => {
  const env = {
    REPORT_URL: "https://example.com/report",
    REPORT_ID: "42-1",
    COMMIT_SHA: "abc123",
    PULL_REQUEST: "7",
  };
  const noChanges = { suites: [] };

  const fakes = (existing = []) => {
    const writes = [];
    const calls = [];
    const bucket = {
      write: async (key, data) => writes.push({ key, data }),
      presign: (key) => `https://bucket/${key}?signed`,
    };
    const github = async (path, init = {}) => {
      calls.push({ path, method: init.method ?? "GET", body: init.body && JSON.parse(init.body) });
      if (path.startsWith("/issues/7/comments?")) {
        const page = Number(new URL(path, "https://x").searchParams.get("page"));
        return existing.slice((page - 1) * 100, page * 100);
      }
      return {};
    };
    return { writes, calls, bucket, github, readImage: (path) => `file:${path}` };
  };

  test("uploads the images, sets a pending status and comments", async () => {
    const { writes, calls, ...deps } = fakes();
    const changes = await review({ report, env, ...deps });
    expect(changes).toHaveLength(2);
    expect(writes.map(({ key }) => key)).toEqual([
      "reviews/42-1/list-expected.png",
      "reviews/42-1/list-actual.png",
      "reviews/42-1/list-diff.png",
      "reviews/42-1/list-dark-actual.png",
    ]);
    expect(writes[0].data).toBe("file:/results/list-expected.png");
    const status = calls.find(({ path }) => path === "/statuses/abc123");
    expect(status.method).toBe("POST");
    expect(status.body).toMatchObject({
      context: "Visual review",
      state: "pending",
      target_url: env.REPORT_URL,
    });
    const posted = calls.find(
      ({ path, method }) => path === "/issues/7/comments" && method === "POST"
    );
    expect(posted.body.body).toContain("<!-- visual-review -->");
    expect(posted.body.body).toContain("https://bucket/reviews/42-1/list-diff.png?signed");
  });

  test("updates the existing comment when the changes are gone", async () => {
    const others = Array.from({ length: 100 }, (_, id) => ({ id, body: "other" }));
    const { writes, calls, ...deps } = fakes([
      ...others,
      { id: 500, body: "<!-- visual-review -->\nold" },
    ]);
    await review({ report: noChanges, env, ...deps });
    expect(writes).toEqual([]);
    expect(calls.find(({ path }) => path === "/statuses/abc123").body.state).toBe("success");
    const patched = calls.find(({ method }) => method === "PATCH");
    expect(patched.path).toBe("/issues/comments/500");
    expect(patched.body.body).toContain("No visual changes");
    expect(calls.some(({ method, path }) => method === "POST" && path.startsWith("/issues"))).toBe(
      false
    );
  });

  test("doesn't comment without changes or an existing comment", async () => {
    const { calls, ...deps } = fakes([{ id: 1, body: "other" }]);
    await review({ report: noChanges, env, ...deps });
    expect(calls.filter(({ method }) => method !== "GET").map(({ path }) => path)).toEqual([
      "/statuses/abc123",
    ]);
  });

  test("sets a success status when approved", async () => {
    const { calls, ...deps } = fakes();
    await review({ report, env: { ...env, VISUAL_APPROVED: "1" }, ...deps });
    const status = calls.find(({ path }) => path === "/statuses/abc123");
    expect(status.body.state).toBe("success");
    expect(status.body.description).toContain("approved");
  });
});
