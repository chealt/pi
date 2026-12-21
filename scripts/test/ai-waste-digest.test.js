import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  groupFailures,
  guidance,
  logTail,
  renderDigest,
  reviewFindings,
  reworkCommits,
  skillDescription,
} from "../ai-waste-digest.mjs";

describe("ai-waste-digest", () => {
  test("keeps the readable end of a failed run's log", () => {
    const log = [
      "Lint\tRun lint\t\uFEFF2026-12-21T18:11:16.1339774Z ##[group]Run bun run lint",
      "Lint\tRun lint\t2026-12-21T18:11:16.2Z \u001b[36;1msrc/a.js\u001b[0m (1ms)",
      "Lint\tRun lint\t2026-12-21T18:11:16.3Z ",
      "Lint\tRun lint\t2026-12-21T18:11:16.4Z Format issues found in above 1 files.",
      "Lint\tRun lint\t2026-12-21T18:11:16.5Z ##[error]Process completed with exit code 1.",
    ].join("\n");
    expect(logTail(log)).toBe("src/a.js (1ms)\nFormat issues found in above 1 files.");
    expect(logTail(log, 1)).toBe("Format issues found in above 1 files.");
    expect(logTail(undefined)).toBe("");
  });

  test("groups failed runs by workflow and job, the most frequent first", () => {
    const run = (name, headBranch, jobs) => ({ name, headBranch, url: `u/${headBranch}`, jobs });
    const groups = groupFailures([
      run("UI", "a", ["Check formatting"]),
      run("Docs", "a", []),
      run("UI", "b", ["Check formatting", "E2E"]),
    ]);
    expect(groups.map(({ check, runs }) => [check, runs.length])).toEqual([
      ["UI / Check formatting", 2],
      ["Docs", 1],
      ["UI / E2E", 1],
    ]);
  });

  test("keeps the review comments that asked for changes, cut short", () => {
    const comments = [
      { body: "<!-- css-sustainability-check -->\nBad\nVERDICT: CHANGES NEEDED", html_url: "c1" },
      { body: "<!-- css-sustainability-check -->\nVERDICT: OK", html_url: "c2" },
      { body: "<!-- pr-review:abc -->\nFix it\nVERDICT: CHANGES NEEDED", html_url: "c3" },
      { body: "Looks good, VERDICT: CHANGES NEEDED", html_url: "c4" },
    ];
    expect(reviewFindings(comments).map(({ kind, url }) => [kind, url])).toEqual([
      ["CSS sustainability", "c1"],
      ["PR review", "c3"],
    ]);
    expect(reviewFindings(comments, 10)[0].body).toBe("<!-- css-s\n[…]");
  });

  test("counts the rework commits of each pull request", () => {
    const commits = (...lines) => lines.map((messageHeadline) => ({ messageHeadline }));
    const pulls = [
      {
        number: 1,
        title: "A",
        url: "p1",
        commits: commits("feat: a", "harness-ui: format live.js"),
      },
      {
        number: 2,
        title: "B",
        url: "p2",
        commits: commits("feat: b", "fix: address the PR review of #2", "fix the e2e test"),
      },
      { number: 3, title: "C", url: "p3", commits: commits("feat: c") },
    ];
    expect(reworkCommits(pulls)).toEqual([
      {
        number: 2,
        title: "B",
        url: "p2",
        total: 3,
        rework: ["fix: address the PR review of #2", "fix the e2e test"],
      },
      { number: 1, title: "A", url: "p1", total: 2, rework: ["harness-ui: format live.js"] },
    ]);
  });

  test("lists the skills and docs that exist", () => {
    expect(skillDescription("---\nname: x\ndescription: Do x well.\n---\n# X")).toBe("Do x well.");
    expect(skillDescription("# No front matter")).toBe("");
    const root = mkdtempSync(join(tmpdir(), "ai-waste-"));
    mkdirSync(join(root, "packages/pi-config/skills/css"), { recursive: true });
    mkdirSync(join(root, "packages/pi-config/skills/empty"), { recursive: true });
    writeFileSync(
      join(root, "packages/pi-config/skills/css/SKILL.md"),
      "---\nname: css\ndescription: Write CSS.\n---\n"
    );
    mkdirSync(join(root, "packages/harness-cli/skills/rebase"), { recursive: true });
    writeFileSync(
      join(root, "packages/harness-cli/skills/rebase/SKILL.md"),
      "---\nname: rebase\ndescription: Rebase a branch.\n---\n"
    );
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs/CI.md"), "# CI");
    writeFileSync(join(root, "docs/notes.txt"), "");
    expect(guidance(root)).toEqual({
      skills: [
        {
          path: "packages/pi-config/skills/css",
          name: "css",
          description: "Write CSS.",
        },
        {
          path: "packages/harness-cli/skills/rebase",
          name: "rebase",
          description: "Rebase a branch.",
        },
      ],
      docs: ["docs/CI.md"],
    });
  });

  test("renders the digest, quoting review comments under its own headings", () => {
    const digest = renderDigest({
      since: "2026-12-20T00:00:00.000Z",
      failures: groupFailures([
        { name: "UI", headBranch: "a", url: "u1", jobs: ["Lint"], log: "error ```x```" },
      ]),
      findings: [{ kind: "PR review", url: "c1", body: "## Fixed\n\nVERDICT: CHANGES NEEDED" }],
      rework: [],
      guide: {
        skills: [{ path: "packages/pi-config/skills/css", name: "css", description: "Write CSS." }],
        docs: ["docs/CI.md"],
      },
    });
    expect(digest).toContain("### UI / Lint: 1 failed run on 1 branch\n\n- a: u1");
    expect(digest).toContain("````text\nerror ```x```\n````");
    expect(digest).toContain("### PR review: c1\n\n> ## Fixed\n>\n> VERDICT: CHANGES NEEDED");
    expect(digest).toContain("## Rework commits\n\nNone.");
    expect(digest).toContain("- packages/pi-config/skills/css: Write CSS.");
    expect(digest).toContain("Docs: AGENTS.md, docs/CI.md");
  });
});
