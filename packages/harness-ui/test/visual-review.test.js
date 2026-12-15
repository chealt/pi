import { describe, expect, test } from "bun:test";
import {
  commentMarkdown,
  imageName,
  reportTests,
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
