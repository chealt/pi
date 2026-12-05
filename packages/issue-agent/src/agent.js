import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { openDurableHarness } from "@chealt/harness";
import { createGitHub } from "./github.js";
import { createIssueAgentLogger } from "./log.js";
import {
  buildContinuationPrompt,
  buildPrompt,
  buildWarningPrompt,
  issueDepth,
  labelNames,
  modelFromLabels,
  parsePlan,
  parseResult,
  sessionIdFor,
  subIssueBody,
} from "./plan.js";

const DEFAULT_BUDGET_MS = 5 * 60 * 1000;
const DEFAULT_WARNING_MS = 30 * 1000;
const DEFAULT_MAX_DEPTH = 3;
const PLAN_POLL_MS = 1000;

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
};

const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

const blockIssue = async ({ github, issue, blockedLabel, reason }) => {
  await github.ensureLabel(blockedLabel, "b60205", "The issue agent stopped without delivering");
  await github.addLabel(issue.number, blockedLabel);
  await github.commentIssue(
    issue.number,
    `The issue agent stopped without delivering:\n\n> ${reason}\n\nRemove the \`${blockedLabel}\` label to try again.`
  );
};

const deliverIssue = async ({ github, issue, pr }) => {
  await github.commentIssue(
    issue.number,
    pr === ""
      ? "Delivered, but the agent did not record the pull request URL. Check the repository's open pull requests."
      : `Delivered in ${pr}.`
  );
};

const splitIssue = async ({
  github,
  issue,
  plan,
  depth,
  subtaskLabels,
  blockedLabel,
  dispatchSubIssues,
}) => {
  const subtasks = plan?.subtasks ?? [];
  if (subtasks.length === 0) {
    await blockIssue({
      github,
      issue,
      blockedLabel,
      reason: "the agent asked to split the issue but did not provide sub-issues",
    });
    return { action: "blocked", reason: "no-subtasks" };
  }
  for (const label of subtaskLabels) {
    await github.ensureLabel(label, "0e8a16", "Created by the issue agent");
  }
  const created = [];
  for (const subtask of subtasks) {
    const createdIssue = await github.createSubIssue({
      title: subtask.title,
      body: subIssueBody({ body: subtask.body, parent: issue.number, depth: depth + 1 }),
      labels: subtaskLabels,
    });
    created.push(createdIssue);
    // A token that is not the workflow's GITHUB_TOKEN triggers issues.opened
    // on its own. GITHUB_TOKEN does not, so dispatch each sub-issue instead.
    if (dispatchSubIssues) {
      await github.dispatchWorkflow(createdIssue.number);
    }
  }
  const lines = created.map(
    (createdIssue, index) => `- ${createdIssue.url} — ${subtasks[index].title}`
  );
  await github.commentIssue(
    issue.number,
    `Split into ${created.length} sub-issue${created.length === 1 ? "" : "s"}:\n\n${lines.join("\n")}\n\nEach sub-issue runs the same workflow.`
  );
  return {
    action: "split",
    reason: plan?.reason,
    created: created.map((createdIssue) => createdIssue.url),
  };
};

/**
 * Run one issue through the durable harness.
 *
 * The agent gets a stable session per issue, a hard time budget and a
 * plan/result file protocol. If it delivers, the issue gets a pull request
 * link. If it cannot, the driver creates sub-issues from its plan; opening
 * those triggers this workflow again.
 */
const runIssueAgent = async (options) => {
  const {
    issue,
    repo,
    cwd = process.cwd(),
    budgetMs = DEFAULT_BUDGET_MS,
    warningMs = DEFAULT_WARNING_MS,
    maxDepth = DEFAULT_MAX_DEPTH,
    blockedLabel = "agent:blocked",
    subtaskLabels = [],
    dispatchSubIssues = false,
    resultDirectory = join(cwd, ".pi", "issue-agent"),
    modelId,
    thinkingLevel,
    openHarness = openDurableHarness,
    github: providedGitHub,
    logger: providedLogger,
    now = Date.now,
    env = process.env,
  } = options;

  if (typeof repo !== "string" || repo === "") {
    throw new Error("runIssueAgent needs a repository, for example chealt/pi");
  }
  if (issue === undefined || !Number.isInteger(issue.number)) {
    throw new Error("runIssueAgent needs an issue with a number");
  }

  const logger = providedLogger ?? createIssueAgentLogger();
  if (labelNames(issue.labels).includes("artisan")) {
    logger.log("skipped: the issue is labelled artisan");
    return { action: "skipped", reason: "the issue is labelled artisan" };
  }

  const github = providedGitHub ?? createGitHub({ repo, cwd, env });
  const depth = issueDepth(issue.body);
  logger.log(`issue #${issue.number} in ${repo} (depth ${depth})`);
  const resultDirectoryPath = resolve(resultDirectory);
  mkdirSync(resultDirectoryPath, { recursive: true });
  const planPath = join(resultDirectoryPath, `${issue.number}.plan.json`);
  const resultPath = join(resultDirectoryPath, `${issue.number}.result.json`);

  if (depth >= maxDepth) {
    const reason = `the issue is at split depth ${depth}, and the maximum is ${maxDepth}`;
    logger.log(`blocked: ${reason}`);
    await blockIssue({ github, issue, blockedLabel, reason });
    return { action: "blocked", reason };
  }

  // A rerun can find the previous run's outcome in the restored workspace.
  let previousPlan = parsePlan(readJson(planPath));
  let previousResult = parseResult(readJson(resultPath));
  // Removing the blocked label is the documented retry. Forget the restored
  // blocked outcome so the agent runs again instead of re-blocking.
  if (previousResult?.status === "blocked" && !labelNames(issue.labels).includes(blockedLabel)) {
    rmSync(planPath, { force: true });
    rmSync(resultPath, { force: true });
    previousPlan = undefined;
    previousResult = undefined;
  }
  if (previousResult?.status === "delivered") {
    logger.log(`already delivered in ${previousResult.pr || "an earlier run"}`);
    await deliverIssue({ github, issue, pr: previousResult.pr });
    return { action: "delivered", pr: previousResult.pr };
  }
  if (previousResult?.status === "blocked") {
    logger.log(`already blocked: ${previousResult.reason}`);
    await blockIssue({ github, issue, blockedLabel, reason: previousResult.reason });
    return { action: "blocked", reason: previousResult.reason };
  }
  if (previousPlan?.decision === "split" || previousResult?.status === "split") {
    logger.log("continuing a split plan from an earlier run");
    return splitIssue({
      github,
      issue,
      plan: previousPlan,
      depth,
      subtaskLabels,
      blockedLabel,
      dispatchSubIssues,
    });
  }

  const startedAt = now();
  const deadline = startedAt + budgetMs;
  const sessionId = sessionIdFor(repo, issue.number);
  const selectedModel = modelId ?? modelFromLabels(issue.labels);
  logger.log(
    `opening session ${sessionId}${selectedModel === undefined ? "" : ` with model ${selectedModel}`}`
  );
  const harness = await openHarness({
    cwd,
    sessionId,
    resume: false,
    approve: true,
    mode: "print",
    modelId: selectedModel,
    thinkingLevel,
  });
  const { session } = harness;
  const unsubscribe =
    typeof session.subscribe === "function" ? session.subscribe(logger.event) : () => {};

  let runError;
  const abort = async () => {
    try {
      await session.abort();
    } catch {
      // The run may already have settled.
    }
  };
  const warningAt = deadline - Math.min(warningMs, Math.floor(budgetMs / 2));
  const warningTimer = setTimeout(
    () => {
      logger.log("warning: asking the agent to stop and wrap up");
      session.steer(buildWarningPrompt()).catch(() => {});
    },
    Math.max(0, warningAt - now())
  );
  const deadlineTimer = setTimeout(
    () => {
      void abort();
    },
    Math.max(0, deadline - now())
  );
  const planTimer = setInterval(() => {
    if (parsePlan(readJson(planPath))?.decision === "split") {
      logger.log("plan decision is split; stopping the agent");
      void abort();
    }
  }, PLAN_POLL_MS);

  try {
    // Continue a run a crash interrupted, under the same deadline. On a fresh
    // session this is a no-op.
    try {
      await harness.resume();
    } catch (error) {
      runError = error;
    }

    const resumedPlan = parsePlan(readJson(planPath)) ?? previousPlan;
    const resumedResult = parseResult(readJson(resultPath)) ?? previousResult;
    const finished = resumedResult !== undefined || resumedPlan?.decision === "split";
    // A continuation needs the original prompt in the transcript. If the
    // session was lost but the plan file survived, send the full prompt.
    const hasTranscript = (harness.sessionManager?.getEntryCount?.() ?? 0) > 1;
    if (!finished) {
      const prompt =
        resumedPlan?.decision === "deliver" && hasTranscript
          ? buildContinuationPrompt({
              issue,
              repo,
              planPath,
              resultPath,
              deadline: new Date(deadline),
              budgetSeconds: Math.max(0, Math.round((deadline - now()) / 1000)),
            })
          : buildPrompt({
              issue,
              repo,
              planPath,
              resultPath,
              deadline: new Date(deadline),
              budgetSeconds: Math.round(budgetMs / 1000),
              depth,
            });
      logger.log(`running the agent with a ${Math.round(budgetMs / 1000)}s budget`);
      try {
        await harness.prompt(prompt);
      } catch (error) {
        runError = error;
      }
    }
  } finally {
    clearTimeout(warningTimer);
    clearTimeout(deadlineTimer);
    clearInterval(planTimer);
    unsubscribe();
    logger.end();
    await harness.close();
  }

  const plan = parsePlan(readJson(planPath)) ?? previousPlan;
  const result = parseResult(readJson(resultPath)) ?? previousResult;

  if (result?.status === "delivered") {
    logger.log(`delivered in ${result.pr || "an unrecorded pull request"}`);
    await deliverIssue({ github, issue, pr: result.pr });
    return { action: "delivered", pr: result.pr };
  }
  if (result?.status === "blocked") {
    logger.log(`blocked: ${result.reason}`);
    await blockIssue({ github, issue, blockedLabel, reason: result.reason });
    return { action: "blocked", reason: result.reason };
  }
  if (plan?.decision === "split" || result?.status === "split") {
    logger.log("splitting the issue into sub-issues");
    return splitIssue({
      github,
      issue,
      plan,
      depth,
      subtaskLabels,
      blockedLabel,
      dispatchSubIssues,
    });
  }
  if (plan?.decision === "deliver") {
    // The agent may have opened the pull request without writing the result.
    const pullRequest = await github.findPullRequest(`agent/issue-${issue.number}`);
    if (pullRequest !== undefined) {
      logger.log(`delivered in ${pullRequest.url}`);
      await deliverIssue({ github, issue, pr: pullRequest.url });
      return { action: "delivered", pr: pullRequest.url };
    }
    logger.log("no pull request was opened; splitting the issue into sub-issues");
    return splitIssue({
      github,
      issue,
      plan,
      depth,
      subtaskLabels,
      blockedLabel,
      dispatchSubIssues,
    });
  }

  const reason =
    runError === undefined
      ? "the agent finished without recording a plan or a result"
      : `the agent failed: ${errorMessage(runError)}`;
  logger.log(`blocked: ${reason}`);
  await blockIssue({ github, issue, blockedLabel, reason });
  return { action: "error", reason };
};

/** Forget a previous run's plan and result, e.g. before retrying an issue by hand. */
const resetIssueAgent = ({ issueNumber, cwd = process.cwd() }) => {
  const directory = join(cwd, ".pi", "issue-agent");
  rmSync(join(directory, `${issueNumber}.plan.json`), { force: true });
  rmSync(join(directory, `${issueNumber}.result.json`), { force: true });
};

export { resetIssueAgent, runIssueAgent };
