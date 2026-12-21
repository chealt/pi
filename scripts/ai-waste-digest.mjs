#!/usr/bin/env bun
/**
 * A Markdown digest of the AI effort the repository wasted lately, for the
 * AI waste workflow (.github/workflows/ai-waste.yml): failed checks, review
 * findings that asked for changes, and the rework commits that followed,
 * plus the skills and guidelines that exist already.
 *
 *   bun scripts/ai-waste-digest.mjs [--hours 24] [--repo owner/name] > digest.md
 *
 * Reads GitHub through the `gh` CLI (GH_TOKEN, GH_REPO).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Most failed runs whose logs it reads, newest first. */
const MAX_LOGS = 30;
/** Lines of each failed run's log it keeps, from the end. */
const LOG_LINES = 25;
/** Checks whose findings are review comments: their logs say only the verdict. */
const REVIEW_CHECKS = ["CSS sustainability check", "PR review"];
/** Characters of each review comment it keeps. */
const COMMENT_CHARS = 2500;

const REVIEW_MARKERS = ["<!-- css-sustainability-check -->", "<!-- pr-review:"];

/**
 * Commit headlines that redo work after a check or a review failed it:
 * review fixes, formatting, lint, rebases and the like.
 */
const REWORK =
  /\b(review|format(ting)?|lint|rebase|address|fix (the )?(checks?|ci|tests?|e2e)|flak)/i;

/**
 * The end of a failed run's log (`gh run view --log-failed`), readable: the
 * job and step columns and timestamps dropped, colors stripped, blank and
 * group lines skipped, at most `lines` lines.
 */
const logTail = (log, lines = LOG_LINES) =>
  String(log ?? "")
    .split("\n")
    .map((line) =>
      line
        .split("\t")
        .at(-1)
        // oxlint-disable-next-line no-control-regex -- ANSI color codes.
        .replace(/\u001b\[[0-9;]*m|\^\[\[[0-9;]*m/g, "")
        .replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "")
        .trimEnd()
    )
    .filter(
      (line) =>
        line.trim() !== "" &&
        !/^##\[(end)?group\]/.test(line) &&
        !line.startsWith("##[error]Process completed with exit code")
    )
    .slice(-lines)
    .join("\n");

/**
 * Failed runs (`[{ name, headBranch, url, jobs: [name], log? }]`) grouped by
 * workflow and job: `[{ check, runs }]`, the most frequent first.
 */
const groupFailures = (runs) => {
  const groups = new Map();
  for (const run of runs) {
    const jobs = run.jobs?.length > 0 ? run.jobs : [""];
    for (const job of jobs) {
      const check = job === "" || job === run.name ? run.name : `${run.name} / ${job}`;
      if (!groups.has(check)) {
        groups.set(check, []);
      }
      groups.get(check).push(run);
    }
  }
  return [...groups]
    .map(([check, list]) => ({ check, runs: list }))
    .sort((a, b) => b.runs.length - a.runs.length || a.check.localeCompare(b.check));
};

/**
 * Review comments (issue comments, `{ body, html_url }`) from the CSS
 * sustainability check and the PR review that asked for changes, each cut
 * to `chars`: `[{ kind, url, body }]`.
 */
const reviewFindings = (comments, chars = COMMENT_CHARS) =>
  comments
    .filter(
      (comment) =>
        REVIEW_MARKERS.some((marker) => comment.body?.startsWith(marker)) &&
        comment.body.includes("VERDICT: CHANGES NEEDED")
    )
    .map((comment) => ({
      kind: comment.body.startsWith(REVIEW_MARKERS[0]) ? "CSS sustainability" : "PR review",
      url: comment.html_url,
      body: comment.body.length > chars ? `${comment.body.slice(0, chars)}\n[…]` : comment.body,
    }));

/**
 * The rework commits of pull requests (`{ number, title, url, commits:
 * [{ messageHeadline }] }`): `[{ number, title, url, total, rework }]` for
 * those with any, the most first.
 */
const reworkCommits = (pulls) =>
  pulls
    .map(({ number, title, url, commits = [] }) => ({
      number,
      title,
      url,
      total: commits.length,
      rework: commits.map((commit) => commit.messageHeadline).filter((line) => REWORK.test(line)),
    }))
    .filter((pull) => pull.rework.length > 0)
    .sort((a, b) => b.rework.length - a.rework.length || a.number - b.number);

/** A skill's `description` from its SKILL.md front matter, else "". */
const skillDescription = (text) =>
  /^---\n[\s\S]*?^description:\s*(.+)$[\s\S]*?^---/m.exec(text)?.[1].trim() ?? "";

/** The repository's guidance for agents: skills, AGENTS.md and docs. */
const guidance = (root) => {
  const skills = ["packages/pi-config/skills", "packages/harness-cli/skills"].flatMap((dir) => {
    const skillsDir = join(root, dir);
    if (!existsSync(skillsDir)) {
      return [];
    }
    return readdirSync(skillsDir)
      .filter((name) => existsSync(join(skillsDir, name, "SKILL.md")))
      .map((name) => ({
        path: `${dir}/${name}`,
        name,
        description: skillDescription(readFileSync(join(skillsDir, name, "SKILL.md"), "utf8")),
      }));
  });
  const docsDir = join(root, "docs");
  const docs = existsSync(docsDir)
    ? readdirSync(docsDir)
        .filter((name) => name.endsWith(".md"))
        .map((name) => `docs/${name}`)
    : [];
  return { skills, docs };
};

const fence = (text) => {
  const ticks = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${ticks}text\n${text}\n${ticks}`;
};

/** The digest as Markdown. */
const renderDigest = ({ since, failures, findings, rework, guide }) => {
  const out = [`# Wasted AI effort since ${since}`, ""];
  out.push("## Failed checks", "");
  if (failures.length === 0) {
    out.push("None.", "");
  }
  for (const { check, runs } of failures) {
    const branches = [...new Set(runs.map((run) => run.headBranch))];
    out.push(
      `### ${check}: ${runs.length} failed run${runs.length === 1 ? "" : "s"} on ${branches.length} branch${branches.length === 1 ? "" : "es"}`,
      ""
    );
    for (const run of runs) {
      out.push(`- ${run.headBranch}: ${run.url}`);
    }
    out.push("");
    for (const run of runs.filter((candidate) => candidate.log)) {
      out.push(`Log of ${run.url}:`, "", fence(run.log), "");
    }
  }
  out.push("## Review findings that asked for changes", "");
  if (findings.length === 0) {
    out.push("None.", "");
  }
  for (const finding of findings) {
    const quoted = finding.body
      .split("\n")
      .map((line) => (line === "" ? ">" : `> ${line}`))
      .join("\n");
    out.push(`### ${finding.kind}: ${finding.url}`, "", quoted, "");
  }
  out.push("## Rework commits", "");
  if (rework.length === 0) {
    out.push("None.", "");
  }
  for (const pull of rework) {
    out.push(
      `- #${pull.number} ${pull.title} (${pull.url}): ${pull.rework.length} of ${pull.total} commits`
    );
    for (const line of pull.rework) {
      out.push(`  - ${line}`);
    }
  }
  if (rework.length > 0) {
    out.push("");
  }
  out.push("## Guidance that exists already", "", "Skills:", "");
  for (const skill of guide.skills) {
    out.push(`- ${skill.path}: ${skill.description}`);
  }
  out.push("", "Docs: AGENTS.md, " + guide.docs.join(", "), "");
  return out.join("\n");
};

/** `gh` output can be large: paginated comments, logs, many pull request commits. */
const GH_MAX_BUFFER = 64 * 1024 * 1024;

const ghJson = (args) =>
  JSON.parse(execFileSync("gh", args, { encoding: "utf8", maxBuffer: GH_MAX_BUFFER }) || "null");

const ghText = (args) => {
  try {
    return execFileSync("gh", args, { encoding: "utf8", maxBuffer: GH_MAX_BUFFER });
  } catch {
    return "";
  }
};

/** Reads GitHub for the last `hours` and returns the digest. */
const collect = ({ hours = 24, repo, root = process.cwd() } = {}) => {
  const sinceDate = new Date(Date.now() - hours * 3600 * 1000);
  const since = sinceDate.toISOString();
  const repoArgs = repo ? ["--repo", repo] : [];
  // `gh run list`'s `name` is the run title (`run-name:`), not the workflow.
  const runs = (
    ghJson([
      "run",
      "list",
      ...repoArgs,
      "--status",
      "failure",
      "--created",
      `>=${since}`,
      "--limit",
      "200",
      "--json",
      "databaseId,workflowName,headBranch,event,url,createdAt",
    ]) ?? []
  )
    .filter((run) => run.event === "pull_request" || run.event === "push")
    .map((run) => ({ ...run, name: run.workflowName }));
  runs.forEach((run, index) => {
    const view = ghJson(["run", "view", String(run.databaseId), ...repoArgs, "--json", "jobs"]);
    run.jobs = (view?.jobs ?? [])
      .filter((job) => job.conclusion === "failure")
      .map((job) => job.name);
    if (index < MAX_LOGS && !REVIEW_CHECKS.includes(run.name)) {
      run.log = logTail(
        ghText(["run", "view", String(run.databaseId), ...repoArgs, "--log-failed"])
      );
    }
  });
  const name = repo ?? ghJson(["repo", "view", "--json", "nameWithOwner"]).nameWithOwner;
  const comments =
    ghJson([
      "api",
      "--paginate",
      "--slurp",
      `repos/${name}/issues/comments?since=${since}&per_page=100`,
    ])?.flat() ?? [];
  const pulls =
    ghJson([
      "pr",
      "list",
      ...repoArgs,
      "--state",
      "all",
      "--search",
      `updated:>=${since.slice(0, 10)}`,
      "--limit",
      "100",
      "--json",
      "number,title,url",
    ]) ?? [];
  for (const pull of pulls) {
    pull.commits = (
      ghJson(["api", `repos/${name}/pulls/${pull.number}/commits?per_page=100`]) ?? []
    ).map((commit) => ({ messageHeadline: commit.commit.message.split("\n")[0] }));
  }
  return renderDigest({
    since,
    failures: groupFailures(runs),
    findings: reviewFindings(comments),
    rework: reworkCommits(pulls),
    guide: guidance(root),
  });
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  const option = (name) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };
  const hours = Number(option("--hours") ?? 24);
  process.stdout.write(collect({ hours, repo: option("--repo") ?? process.env.GH_REPO }));
}

export {
  groupFailures,
  guidance,
  logTail,
  renderDigest,
  reviewFindings,
  reworkCommits,
  skillDescription,
};
