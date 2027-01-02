const MARKER_PATTERN = /<!--\s*pi-issue-agent\s+(\{[\s\S]*?\})\s*-->/;
const MAX_SUBTASKS = 8;
const MAX_BODY_LENGTH = 20_000;

const NO_ATTRIBUTION_RULE = "Do not add `Co-authored-by` trailers to commits or pull requests.";

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

const truncate = (text, length) =>
  text.length <= length ? text : `${text.slice(0, length)}\n\n[truncated]`;

/**
 * The machine-readable marker the workflow puts in every sub-issue body.
 * A root issue has no marker and a depth of 0.
 */
const parseMarker = (body) => {
  if (typeof body !== "string") {
    return undefined;
  }
  const match = MARKER_PATTERN.exec(body);
  if (match === null) {
    return undefined;
  }
  try {
    const marker = JSON.parse(match[1]);
    const parent = Number.isInteger(marker.parent) && marker.parent > 0 ? marker.parent : undefined;
    const depth = Number.isInteger(marker.depth) && marker.depth >= 0 ? marker.depth : undefined;
    if (parent === undefined && depth === undefined) {
      return undefined;
    }
    return { parent, depth: depth ?? 0 };
  } catch {
    return undefined;
  }
};

const issueDepth = (body) => parseMarker(body)?.depth ?? 0;

const issueParent = (body) => parseMarker(body)?.parent;

const markerFor = ({ parent, depth }) =>
  `<!-- pi-issue-agent ${JSON.stringify({ parent, depth })} -->`;

/** A stable session id per repository and issue, so a rerun continues the same transcript. */
const sessionIdFor = (repo, number) => `issue-${repo.replace(/[^A-Za-z0-9]+/g, "-")}-${number}`;

const normalizeSubtasks = (value) => {
  if (!Array.isArray(value)) {
    return [];
  }
  const subtasks = [];
  for (const candidate of value) {
    if (!isObject(candidate)) {
      continue;
    }
    const title = typeof candidate.title === "string" ? candidate.title.trim() : "";
    if (title === "") {
      continue;
    }
    const body = typeof candidate.body === "string" ? candidate.body.trim() : "";
    subtasks.push({ title, body });
    if (subtasks.length === MAX_SUBTASKS) {
      break;
    }
  }
  return subtasks;
};

const parsePlan = (value) => {
  if (!isObject(value) || (value.decision !== "deliver" && value.decision !== "split")) {
    return undefined;
  }
  const subtasks = normalizeSubtasks(value.subtasks);
  if (value.decision === "split" && subtasks.length === 0) {
    return undefined;
  }
  return {
    decision: value.decision,
    reason: typeof value.reason === "string" ? value.reason.trim() : "",
    subtasks,
  };
};

const parseResult = (value) => {
  if (
    !isObject(value) ||
    (value.status !== "delivered" &&
      value.status !== "done" &&
      value.status !== "blocked" &&
      value.status !== "split")
  ) {
    return undefined;
  }
  return {
    status: value.status,
    pr: typeof value.pr === "string" ? value.pr.trim() : "",
    reason: typeof value.reason === "string" ? value.reason.trim() : "",
  };
};

const labelNames = (labels) =>
  (labels ?? []).map((label) => (typeof label === "string" ? label : label?.name)).filter(Boolean);

/**
 * An issue can choose its model with a `model:<id>` label, e.g.
 * `model:radius/gpt-6.2-sol`. Without one, the harness uses the
 * repository's default model and thinking level.
 */
const modelFromLabels = (labels) => {
  const label = labelNames(labels).find((name) => name.startsWith("model:"));
  if (label === undefined) {
    return undefined;
  }
  const model = label.slice("model:".length).trim();
  return model === "" ? undefined : model;
};

const issueSummary = (issue) => {
  const labels = labelNames(issue.labels);
  return [
    `#${issue.number}: ${issue.title}`,
    labels.length > 0 ? `Labels: ${labels.join(", ")}` : undefined,
    issue.url === undefined ? undefined : `URL: ${issue.url}`,
  ]
    .filter(Boolean)
    .join("\n");
};

const planSchema = `{
  "decision": "deliver" | "split",
  "reason": "one line",
  "subtasks": [
    { "title": "sub-issue title", "body": "what to do, with enough context to start" }
  ]
}`;

const buildPrompt = ({ issue, repo, planPath, resultPath, deadline, budgetSeconds, depth }) => {
  const body = truncate(issue.body === "" ? "(no description)" : issue.body, MAX_BODY_LENGTH);
  return `You are the pi issue agent for ${repo}.

${issueSummary(issue)}
Depth: ${depth}

<issue>
${body}
</issue>

Your job: deliver this issue in a pull request if it can be done in about ${budgetSeconds} seconds of agent time. If it cannot, split it into sub-issues. The driver aborts you at the hard deadline, ${deadline.toISOString()}.

Protocol:
1. Before editing anything, write your plan as JSON to ${planPath}. Use the bash tool, for example:
   mkdir -p "$(dirname "${planPath}")"
   cat > "${planPath}" <<'JSON'
   {"decision":"deliver","reason":"...","subtasks":[{"title":"...","body":"..."}]}
   JSON
   The plan is exactly one of:
   - {"decision":"deliver","reason":"...","subtasks":[...]}
     You believe you can deliver this issue in the remaining time. The subtasks are the fallback split if you run out of time; make each one smaller than this issue.
   - {"decision":"split","reason":"...","subtasks":[...]}
     The issue cannot be delivered in one run. Write 2-6 sub-issues, each independently deliverable in about ${budgetSeconds} seconds. Then stop.

   Schema: ${planSchema}

2. If the decision is "deliver":
   - Create or reuse the branch agent/issue-${issue.number}.
   - Read AGENTS.md and follow the repository's rules.
   - Implement the smallest complete change and run the tests for what you changed.
   - Read packages/pi-config/skills/documentation-sweep/SKILL.md and update the READMEs, docs, site pages, code comments and help text the change makes stale (AGENTS.md).
   - Follow AGENTS.md before pushing: run \`bun run format\`, \`bun run lint\`, the changed packages' tests, and the CSS check when CSS changed. Re-read the issue and check off every requirement before opening the pull request.
   - Commit with a conventional commit message ending in "(#${issue.number})".
   - Push the branch and open a pull request with gh pr create. Its body must include "Closes #${issue.number}".
   - Write {"status":"delivered","pr":"<pull request URL>"} to ${resultPath}.

3. If you cannot finish, stop editing and immediately write the plan with decision "split" and the sub-issues. A partial change is not delivered.

4. If the issue is already done on the default branch (for example a merged pull request implemented it, or nothing is left to change), do not open a pull request. Write {"status":"done","reason":"what already delivers it","pr":"<URL of the pull request that delivered it, if any>"} to ${resultPath} and stop. The driver closes the issue.

5. If the issue is unclear and needs a human decision, write {"status":"blocked","reason":"..."} to ${resultPath} and stop.

Rules:
- ${NO_ATTRIBUTION_RULE}
- Do not create sub-issues yourself. The driver creates them from your plan.
- Do not merge the pull request.
- Do not commit the plan or result files.
- Keep the change focused; no unrelated refactors.
- If you are running out of time, stop editing and write the plan or result immediately.`;
};

const buildContinuationPrompt = ({
  issue,
  repo,
  planPath,
  resultPath,
  deadline,
  budgetSeconds,
}) => `Continue the pi issue agent run for ${repo} ${issueSummary(issue)}.

A plan already exists at ${planPath} with decision "deliver". Continue from that plan and deliver the issue in a pull request. The hard deadline is ${deadline.toISOString()}.

If the plan is no longer valid, rewrite it. If you cannot finish in the remaining ${budgetSeconds} seconds, write the plan with decision "split" and 2-6 sub-issues, then stop. When you open the pull request, write {"status":"delivered","pr":"<URL>"} to ${resultPath}. Before pushing, follow AGENTS.md: format, lint, run the changed packages' tests, run the CSS check when CSS changed, and read packages/pi-config/skills/documentation-sweep/SKILL.md and update the READMEs, docs, site pages, code comments and help text the change makes stale. If the issue is already done on the default branch, write {"status":"done","reason":"...","pr":"<URL, if any>"} instead. ${NO_ATTRIBUTION_RULE} Do not create sub-issues yourself and do not merge the pull request.`;

const buildWarningPrompt = () =>
  'You are almost out of time. Stop editing now. If you have a deliverable pull request, write the result file. Otherwise write the plan with decision "split" and 2-6 sub-issues. Do not start new work.';

/** Issue numbers listed in the driver's "Split into" comments on a parent issue. */
const subIssueNumbers = (comments, author) => {
  const numbers = new Set();
  if (typeof author !== "string" || author === "") {
    return [];
  }
  for (const comment of comments ?? []) {
    if (
      typeof comment?.body !== "string" ||
      comment.author !== author ||
      !comment.body.startsWith("Split into ")
    ) {
      continue;
    }
    for (const match of comment.body.matchAll(/\/issues\/(\d+)/g)) {
      numbers.add(Number(match[1]));
    }
  }
  return [...numbers];
};

const subIssueBody = ({ body, parent, depth }) =>
  [body.trim(), `Parent: #${parent}`, markerFor({ parent, depth })].filter(Boolean).join("\n\n");

export {
  buildContinuationPrompt,
  buildPrompt,
  buildWarningPrompt,
  issueDepth,
  issueParent,
  issueSummary,
  labelNames,
  markerFor,
  modelFromLabels,
  parseMarker,
  parsePlan,
  parseResult,
  sessionIdFor,
  subIssueBody,
  subIssueNumbers,
};
