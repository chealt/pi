// Builds the prompt for the AI visual approval (#548) from the visual review's
// changed screenshots (.github/workflows/visual-review.yml), and parses the
// harness's verdict. Only a report ending in `VERDICT: APPROVE` approves the
// changes; anything else leaves them for a person.
//
//   bun scripts/visual-approval.js build <template> <pr.md> <diff>
//   bun scripts/visual-approval.js parse <report.md>

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { reportTests } from "./html-report.js";
import { reportFile, resolvedReportFile, visualChanges } from "./visual-review.js";

const REPORT_DIR = join(import.meta.dirname, "..", "playwright-report");

// The harness prompt: the instructions, the pull request context and diff,
// then every changed screenshot and the images to look at.
const approvalPrompt = ({ instructions, pullRequest, diff, changes, reportDir = REPORT_DIR }) => {
  const screenshot = (change) => {
    const image = (kind) =>
      change.images[kind] ? `\n  - ${kind}: \`${reportFile(reportDir, change.images[kind])}\`` : "";
    return `### ${change.change === "new" ? "New" : "Changed"}: \`${change.screenshot}\`\n\nTest: ${change.test}\n${image("expected")}${image("actual")}${image("diff")}\n`;
  };
  return [
    instructions.trim(),
    "\n## Pull request\n",
    pullRequest.trim(),
    "\n## Diff\n\n```diff\n",
    diff.trim(),
    "\n```\n",
    "\n## Visual changes\n",
    changes.map(screenshot).join("\n"),
  ].join("\n");
};

// `approved` only for a final `VERDICT: APPROVE`; missing or malformed
// verdicts, or anything after the verdict line, are never approvals.
const parseApproval = (text) => {
  const lastLine = text.trimEnd().split(/\r?\n/).at(-1) ?? "";
  const verdict = /^VERDICT: (APPROVE|NEEDS REVIEW)\s*$/.exec(lastLine)?.[1];
  return verdict === "APPROVE" ? "approved" : "needs-review";
};

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "parse") {
    const text = await readFile(args[0], "utf8");
    process.stdout.write(`${parseApproval(text)}\n`);
  } else if (command === "build") {
    const [template, pullRequest, diff] = args;
    const [instructions, pr, diffText, changes] = await Promise.all([
      readFile(template, "utf8"),
      readFile(pullRequest, "utf8"),
      readFile(diff, "utf8"),
      reportTests(REPORT_DIR).then(visualChanges),
    ]);
    for (const change of changes) {
      for (const path of Object.values(change.images)) {
        await resolvedReportFile(REPORT_DIR, path);
      }
    }
    process.stdout.write(
      approvalPrompt({ instructions, pullRequest: pr, diff: diffText, changes })
    );
  } else {
    console.error(
      "Usage: bun scripts/visual-approval.js build <template> <pr.md> <diff> | parse <report.md>"
    );
    process.exitCode = 1;
  }
}

export { approvalPrompt, parseApproval };
