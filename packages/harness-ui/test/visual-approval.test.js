import { describe, expect, test } from "bun:test";
import { approvalPrompt, parseApproval } from "../scripts/visual-approval.js";

describe("approvalPrompt", () => {
  test("includes the instructions, pull request, diff and every image", () => {
    const prompt = approvalPrompt({
      instructions: "# Approve",
      pullRequest: "PR #548",
      diff: "+ color: red;",
      reportDir: "report",
      changes: [
        {
          test: "sessions › lists",
          change: "changed",
          screenshot: "list.png",
          images: {
            expected: "data/list-expected.png",
            actual: "data/list-actual.png",
            diff: "data/list-diff.png",
          },
        },
      ],
    });
    expect(prompt).toContain("# Approve");
    expect(prompt).toContain("PR #548");
    expect(prompt).toContain("+ color: red;");
    expect(prompt).toContain("### Changed: `list.png`");
    expect(prompt).toContain("`report/data/list-expected.png`");
    expect(prompt).toContain("`report/data/list-actual.png`");
    expect(prompt).toContain("`report/data/list-diff.png`");
  });

  test("refuses an image outside the report", () => {
    for (const path of ["../../secret.png", "/etc/passwd"]) {
      expect(() =>
        approvalPrompt({
          instructions: "# Approve",
          pullRequest: "PR #548",
          diff: "",
          reportDir: "report",
          changes: [
            {
              test: "sessions › lists",
              change: "changed",
              screenshot: "list.png",
              images: { actual: path },
            },
          ],
        })
      ).toThrow("outside");
    }
  });
});

describe("parseApproval", () => {
  test("approves only a final APPROVE verdict", () => {
    expect(parseApproval("Looks intended.\nVERDICT: APPROVE\n")).toBe("approved");
  });

  test("sends NEEDS REVIEW, missing or ambiguous verdicts to a person", () => {
    expect(parseApproval("Broken layout.\nVERDICT: NEEDS REVIEW\n")).toBe("needs-review");
    expect(parseApproval("Looks good")).toBe("needs-review");
    expect(parseApproval("VERDICT: APPROVE\nVERDICT: NEEDS REVIEW\n")).toBe("needs-review");
    expect(parseApproval("VERDICT: APPROVE\nActually, something else.\n")).toBe("needs-review");
    expect(parseApproval("VERDICT: APPROVE (maybe)")).toBe("needs-review");
  });
});
