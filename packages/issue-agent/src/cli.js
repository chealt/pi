#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { closeCompletedParents, runIssueAgent } from "../src/agent.js";
import { createGitHub } from "../src/github.js";

const readJson = (path) => {
  if (path === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
};

const issueFromEvent = (event) => {
  const issue = event?.issue;
  if (issue === undefined) {
    return undefined;
  }
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body ?? "",
    labels: (issue.labels ?? []).map((label) => label.name ?? label),
    author: issue.user?.login,
    url: issue.html_url,
    state: issue.state,
  };
};

const booleanFromEnv = (name, fallback) => {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    return fallback;
  }
  return value === "true" || value === "1";
};

const numberFromEnv = (name, fallback) => {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const main = async () => {
  const repo = process.env.GITHUB_REPOSITORY;
  if (repo === undefined || repo === "") {
    throw new Error("GITHUB_REPOSITORY is required, for example chealt/pi");
  }
  const event = readJson(process.env.GITHUB_EVENT_PATH);
  const issueNumber = numberFromEnv("ISSUE_NUMBER", event?.issue?.number);
  if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
    throw new Error("ISSUE_NUMBER or an issues event payload is required");
  }

  const cwd = resolve(process.env.ISSUE_AGENT_CWD ?? process.cwd());
  const blockedLabel = process.env.ISSUE_AGENT_BLOCKED_LABEL ?? "agent:blocked";

  // A closed sub-issue may complete its parent.
  if (process.env.ISSUE_AGENT_MODE === "close-parents") {
    const agentToken = process.env.ISSUE_AGENT_TOKEN;
    if (agentToken === undefined || agentToken === "") {
      throw new Error("ISSUE_AGENT_TOKEN is required to check split comments");
    }
    const author = await createGitHub({
      repo,
      cwd,
      env: { GH_TOKEN: agentToken },
    }).viewer();
    const result = await closeCompletedParents({
      github: createGitHub({ repo, cwd }),
      issueNumber,
      author,
      blockedLabel,
      logger: console,
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  const fromEvent = issueFromEvent(event);
  const issue =
    fromEvent !== undefined && fromEvent.number === issueNumber
      ? fromEvent
      : await createGitHub({ repo, cwd }).viewIssue(issueNumber);

  const result = await runIssueAgent({
    issue,
    repo,
    cwd,
    budgetMs: numberFromEnv("ISSUE_AGENT_BUDGET_SECONDS", 300) * 1000,
    warningMs: numberFromEnv("ISSUE_AGENT_WARNING_SECONDS", 30) * 1000,
    maxDepth: numberFromEnv("ISSUE_AGENT_MAX_DEPTH", 3),
    blockedLabel,
    subtaskLabels: (process.env.ISSUE_AGENT_SUBTASK_LABELS ?? "")
      .split(",")
      .map((label) => label.trim())
      .filter(Boolean),
    dispatchSubIssues: booleanFromEnv("ISSUE_AGENT_DISPATCH_SUB_ISSUES", false),
    modelId: process.env.ISSUE_AGENT_MODEL || undefined,
    thinkingLevel: process.env.ISSUE_AGENT_THINKING || undefined,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.action === "error") {
    process.exitCode = 1;
  }
};

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
