import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commentMarkdown, review, reviewStatus, visualChanges } from "../scripts/visual-review.js";

const attachment = (name) => ({ name, path: `data/${name}`, contentType: "image/png" });

// The tests of Playwright's HTML report (html-report.js's reportTests).
const tests = [
  {
    testId: "abc-list",
    title: "sessions › lists the sessions",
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
  {
    testId: "abc-transcript",
    title: "sessions › shows a transcript",
    annotations: [],
    results: [{ annotations: [], attachments: [] }],
  },
];

describe("visualChanges", () => {
  test("lists the last attempt's changes with their images", () => {
    expect(visualChanges(tests)).toEqual([
      {
        test: "sessions › lists the sessions",
        testId: "abc-list",
        change: "changed",
        screenshot: "list.png",
        images: {
          expected: "data/list-expected.png",
          actual: "data/list-actual.png",
          diff: "data/list-diff.png",
        },
      },
      {
        test: "sessions › lists the sessions",
        testId: "abc-list",
        change: "new",
        screenshot: "list-dark.png",
        images: { actual: "data/list-dark-actual.png" },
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
    const longTests = [
      {
        testId: "abc-long",
        title: "shows a transcript",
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
    ];
    expect(visualChanges(longTests)).toEqual([
      {
        test: "shows a transcript",
        testId: "abc-long",
        change: "changed",
        screenshot,
        images: {
          expected: `data/${trimmed}-expected.png`,
          actual: `data/${trimmed}-actual.png`,
          diff: `data/${trimmed}-diff.png`,
        },
      },
      {
        test: "shows a transcript",
        testId: "abc-long",
        change: "new",
        screenshot: dark,
        images: { actual: `data/${dark.replace(/\.png$/, "")}-actual.png` },
      },
    ]);
  });
});

describe("reviewStatus", () => {
  test("passes without changes", () => {
    expect(reviewStatus([]).state).toBe("success");
  });

  test("waits with changes, counting them", () => {
    const changes = visualChanges(tests);
    expect(reviewStatus(changes)).toEqual({
      state: "pending",
      description: "1 changed, 1 new: approve the visual changes (Visual approval job)",
    });
  });
});

describe("commentMarkdown", () => {
  test("shows main's and the pull request's screenshots", () => {
    const changes = visualChanges(tests);
    const markdown = commentMarkdown(
      changes,
      "https://ui.test/reports/42-1/ui/",
      "https://run",
      "https://actions/run"
    );
    expect(markdown).toStartWith("<!-- visual-review -->");
    expect(markdown).toContain(
      '<img src="https://ui.test/reports/42-1/ui/visual--list-expected.png" alt="main" width="400">'
    );
    expect(markdown).toContain("### New: `list-dark.png`");
    expect(markdown).toContain("[Playwright report](https://run)");
    // Each test links to itself in the report.
    expect(markdown).toContain("[sessions › lists the sessions](https://run#?testId=abc-list)");
    // The approval link on top, which Link visual approval rewrites to the job.
    expect(markdown).toContain(
      "**[Review and approve the visual changes →](https://actions/run)**"
    );
    expect(markdown).toContain("**harness-ui-visual-review**");
    expect(markdown).not.toContain("visual-approved");
  });

  test("says when nothing changes anymore", () => {
    expect(commentMarkdown([], "", "https://run")).toContain("No visual changes");
  });
});

describe("review", () => {
  const env = {
    SITE_URL: "https://ui.test",
    RUN_URL: "https://github.com/chealt/pi/actions/runs/42",
    REPORT_ID: "42-1",
    COMMIT_SHA: "abc123",
    PULL_REQUEST: "7",
  };

  const fakes = (existing = []) => {
    const writes = [];
    const calls = [];
    const bucket = {
      write: async (key, data) => writes.push({ key, data }),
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

  test("publishes the images in the report's ui/ folder, sets a pending status and comments", async () => {
    const { writes, calls, ...deps } = fakes();
    const changes = await review({ tests, env, ...deps });
    expect(changes).toHaveLength(2);
    expect(writes.map(({ key }) => key)).toEqual([
      "reports/42-1/ui/visual--list-expected.png",
      "reports/42-1/ui/visual--list-actual.png",
      "reports/42-1/ui/visual--list-diff.png",
      "reports/42-1/ui/visual--list-dark-actual.png",
    ]);
    expect(writes[0].data).toBe("file:playwright-report/data/list-expected.png");
    const status = calls.find(({ path }) => path === "/statuses/abc123");
    expect(status.method).toBe("POST");
    expect(status.body).toMatchObject({
      context: "Visual review",
      state: "pending",
      target_url: env.RUN_URL,
    });
    const posted = calls.find(
      ({ path, method }) => path === "/issues/7/comments" && method === "POST"
    );
    expect(posted.body.body).toContain("<!-- visual-review -->");
    expect(posted.body.body).toContain("https://ui.test/reports/42-1/ui/visual--list-diff.png");
  });

  test("updates the existing comment when the changes are gone", async () => {
    const others = Array.from({ length: 100 }, (_, id) => ({ id, body: "other" }));
    const { writes, calls, ...deps } = fakes([
      ...others,
      { id: 500, body: "<!-- visual-review -->\nold" },
    ]);
    await review({ tests: [], env, ...deps });
    expect(writes).toEqual([]);
    expect(calls.find(({ path }) => path === "/statuses/abc123").body).toMatchObject({
      state: "success",
      target_url: "https://ui.test/reports/42-1/",
    });
    const patched = calls.find(({ method }) => method === "PATCH");
    expect(patched.path).toBe("/issues/comments/500");
    expect(patched.body.body).toContain("No visual changes");
    expect(calls.some(({ method, path }) => method === "POST" && path.startsWith("/issues"))).toBe(
      false
    );
  });

  test("refuses an attachment symlink that leaves the report", async () => {
    const root = mkdtempSync(join(tmpdir(), "visual-review-"));
    const dir = join(root, "playwright-report");
    try {
      mkdirSync(dir);
      writeFileSync(join(root, "secret.png"), "secret");
      symlinkSync(join(root, "secret.png"), join(dir, "leak.png"));
      const linked = [
        {
          testId: "abc-link",
          title: "sessions › leaks a file",
          annotations: [],
          results: [
            {
              annotations: [{ type: "visual-change", description: "new: leak.png" }],
              attachments: [
                {
                  name: "leak-actual.png",
                  path: "leak.png",
                  contentType: "image/png",
                },
              ],
            },
          ],
        },
      ];
      const { readImage: _readImage, ...deps } = fakes();
      await expect(review({ tests: linked, dir, env, ...deps })).rejects.toThrow("is outside");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("refuses an attachment outside the report", async () => {
    const outside = [
      {
        testId: "abc-outside",
        title: "sessions › leaks a file",
        annotations: [],
        results: [
          {
            annotations: [{ type: "visual-change", description: "changed: secret.png" }],
            attachments: [
              {
                name: "secret-expected.png",
                path: "../../../etc/passwd",
                contentType: "image/png",
              },
            ],
          },
        ],
      },
    ];
    await expect(review({ tests: outside, env, ...fakes() })).rejects.toThrow(
      "outside playwright-report"
    );
  });

  test("doesn't comment without changes or an existing comment", async () => {
    const { calls, ...deps } = fakes([{ id: 1, body: "other" }]);
    await review({ tests: [], env, ...deps });
    expect(calls.filter(({ method }) => method !== "GET").map(({ path }) => path)).toEqual([
      "/statuses/abc123",
    ]);
  });

  test("stays pending with changes: only the Visual approval job approves", async () => {
    const { calls, ...deps } = fakes();
    await review({ tests, env: { ...env, VISUAL_APPROVED: "1" }, ...deps });
    expect(calls.find(({ path }) => path === "/statuses/abc123").body.state).toBe("pending");
  });
});
