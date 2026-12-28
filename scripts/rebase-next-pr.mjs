#!/usr/bin/env bun
/**
 * Rebase the next pull request that can merge, for the Rebase next PR
 * workflow (.github/workflows/rebase-next-pr.yml). The main ruleset wants
 * branches up to date, and auto-merge does not update them.
 *
 *   bun scripts/rebase-next-pr.mjs
 *
 * It rebases one pull request at a time: each rebase starts all checks and a
 * review again, and each merge puts the other branches behind `main`.
 *
 * Reads and writes GitHub through the `gh` CLI (GH_TOKEN, GH_REPO).
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

/** The statuses that the main ruleset requires. */
const REQUIRED = ["PR review", "Visual review"];
/** The workflow with the last release of a push to main (docs/RELEASING.md). */
const LAST_RELEASE_WORKFLOW = "harness-ui-components.yml";
/**
 * How long an up-to-date pull request can hold the queue. A visual review can
 * wait for a person much longer than its checks run.
 */
const HOLD_MS = 60 * 60 * 1000;

/** The state of a pull request's required checks: failed, passed or pending. */
export const requiredState = (statuses = []) => {
  const list = statuses ?? [];
  const states = REQUIRED.map((name) => list.find(({ context }) => context === name)?.state);
  if (states.some((state) => state === "FAILURE" || state === "ERROR")) {
    return "failed";
  }
  return states.every((state) => state === "SUCCESS") ? "passed" : "pending";
};

/** Whether the workflow can rebase a pull request, and auto-merge can merge it. */
export const isCandidate = (pr) =>
  !pr.isDraft &&
  !pr.isCrossRepository &&
  Boolean(pr.autoMergeRequest) &&
  pr.mergeable !== "CONFLICTING" &&
  !pr.stacked;

/**
 * What to do with the candidates: the pull request that holds the queue, or
 * the ones to rebase, best first. Those that passed their checks go before
 * those that still wait, then the oldest goes first.
 */
export const planRebase = (prs, now = Date.now()) => {
  const open = prs
    .filter(isCandidate)
    .map((pr) => ({ ...pr, state: requiredState(pr.statusCheckRollup) }))
    .filter(({ state }) => state !== "failed");
  const holder = open.find(
    ({ behindBy, headCommittedAt }) => behindBy === 0 && now - Date.parse(headCommittedAt) < HOLD_MS
  );
  if (holder) {
    return { holder, queue: [] };
  }
  const rank = ({ state }) => (state === "passed" ? 0 : 1);
  const queue = open
    .filter(({ behindBy }) => behindBy > 0)
    .sort((a, b) => rank(a) - rank(b) || a.number - b.number);
  return { queue };
};

const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" });
const ghJson = (...args) => JSON.parse(gh(...args));

const report = (line) => {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  }
};

const releasesRun = () =>
  ghJson(
    ...["run", "list", "--workflow", LAST_RELEASE_WORKFLOW, "--branch", "main"],
    ...["--event", "push", "--limit", "10", "--json", "status"]
  ).some(({ status }) => status !== "completed");

const openPullRequests = () =>
  ghJson(
    ...["pr", "list", "--base", "main", "--state", "open", "--limit", "200", "--json"],
    "id,number,isDraft,isCrossRepository,autoMergeRequest,mergeable,headRefOid,statusCheckRollup"
  )
    .filter(isCandidate)
    .map((pr) => {
      const { stack } = ghJson("api", `repos/{owner}/{repo}/pulls/${pr.number}`);
      const compare = ghJson("api", `repos/{owner}/{repo}/compare/main...${pr.headRefOid}`);
      return {
        ...pr,
        stacked: Boolean(stack),
        behindBy: compare.behind_by,
        headCommittedAt: compare.commits.at(-1)?.commit.committer.date,
      };
    });

/** Rebase on GitHub, only if the branch did not move since it was read. */
const rebase = ({ id, headRefOid }) =>
  gh(
    ...["api", "graphql", "-f", `id=${id}`, "-f", `head=${headRefOid}`, "-f"],
    `query=mutation($id: ID!, $head: GitObjectID!) {
      updatePullRequestBranch(
        input: { pullRequestId: $id, expectedHeadOid: $head, updateMethod: REBASE }
      ) { pullRequest { number } }
    }`
  );

const main = () => {
  if (releasesRun()) {
    report("The releases still run and move `main`. The next run starts when they finish.");
    return;
  }
  const { holder, queue } = planRebase(openPullRequests());
  if (holder) {
    report(`#${holder.number} is up to date and waits for its checks.`);
    return;
  }
  for (const pr of queue) {
    try {
      rebase(pr);
      report(`Rebased #${pr.number} onto \`main\`.`);
      return;
    } catch (error) {
      report(`Could not rebase #${pr.number}: ${String(error.stderr || error.message).trim()}`);
    }
  }
  report("No pull request to rebase.");
  // Every rebase failed: show it, for example when the token has no access.
  if (queue.length > 0) {
    process.exitCode = 1;
  }
};

if (import.meta.main) {
  main();
}
