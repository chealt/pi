import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const defaultRun = async (args, { cwd, env } = {}) => {
  const result = await execFileAsync("gh", args, {
    cwd,
    env: { ...process.env, ...env },
    maxBuffer: 10 * 1024 * 1024,
  });
  return result.stdout;
};

const numberFromUrl = (url) => {
  const number = Number(url.split("/").filter(Boolean).at(-1));
  return Number.isInteger(number) && number > 0 ? number : undefined;
};

/**
 * A small wrapper over the `gh` CLI. Pass a different `run` to test the
 * workflow without network access.
 */
const createGitHub = ({ repo, run = defaultRun, cwd, env } = {}) => {
  const gh = (args) => run(args, { cwd, env });

  const commentIssue = async (number, body) => {
    await gh(["issue", "comment", String(number), "--repo", repo, "--body", body]);
  };

  const ensureLabel = async (name, color = "b60205", description = "") => {
    try {
      await gh([
        "label",
        "create",
        name,
        "--repo",
        repo,
        "--color",
        color,
        "--description",
        description,
        "--force",
      ]);
    } catch {
      // The label may already exist without permission to edit it. Adding it
      // to the issue below still works.
    }
  };

  const addLabel = async (number, name) => {
    await gh(["issue", "edit", String(number), "--repo", repo, "--add-label", name]);
  };

  const removeLabel = async (number, name) => {
    try {
      await gh(["issue", "edit", String(number), "--repo", repo, "--remove-label", name]);
    } catch {
      // The issue may not carry the label.
    }
  };

  const closeIssue = async (number, comment) => {
    const args = ["issue", "close", String(number), "--repo", repo, "--reason", "completed"];
    if (comment !== undefined) {
      args.push("--comment", comment);
    }
    await gh(args);
  };

  /** State, body and comments of an issue, for deciding whether its sub-issues are all done. */
  const issueStatus = async (number) => {
    const stdout = await gh([
      "issue",
      "view",
      String(number),
      "--repo",
      repo,
      "--json",
      "number,state,stateReason,body,labels,comments",
    ]);
    const issue = JSON.parse(stdout);
    return {
      number: issue.number,
      state: String(issue.state ?? "").toLowerCase(),
      stateReason: String(issue.stateReason ?? "").toLowerCase(),
      body: issue.body ?? "",
      labels: (issue.labels ?? []).map((label) => label.name ?? label),
      comments: (issue.comments ?? []).map((comment) => ({
        author: comment.author?.login ?? "",
        body: comment.body ?? "",
      })),
    };
  };

  const createSubIssue = async ({ title, body, labels = [] }) => {
    const args = ["issue", "create", "--repo", repo, "--title", title, "--body", body];
    for (const label of labels) {
      args.push("--label", label);
    }
    const url = (await gh(args)).trim();
    const number = numberFromUrl(url);
    if (number === undefined) {
      throw new Error(`gh issue create returned an unexpected URL: ${url}`);
    }
    return { url, number };
  };

  const dispatchWorkflow = async (issueNumber, workflow = "issue-agent.yml") => {
    await gh(["workflow", "run", workflow, "--repo", repo, "-f", `issue=${issueNumber}`]);
  };

  const findPullRequest = async (branch) => {
    const stdout = await gh([
      "pr",
      "list",
      "--repo",
      repo,
      "--head",
      branch,
      "--state",
      "open",
      "--json",
      "number,url",
    ]);
    const pullRequests = JSON.parse(stdout);
    return Array.isArray(pullRequests) ? pullRequests[0] : undefined;
  };

  /** The login of the account `GH_TOKEN` belongs to. */
  const viewer = async () => {
    const login = JSON.parse(await gh(["api", "user"]))?.login;
    if (typeof login !== "string" || login === "") {
      throw new Error("gh api user returned no login");
    }
    return login;
  };

  const viewIssue = async (number) => {
    const stdout = await gh([
      "issue",
      "view",
      String(number),
      "--repo",
      repo,
      "--json",
      "number,title,body,labels,author,url,state",
    ]);
    const issue = JSON.parse(stdout);
    return {
      number: issue.number,
      title: issue.title,
      body: issue.body ?? "",
      labels: (issue.labels ?? []).map((label) => label.name ?? label),
      author: issue.author?.login,
      url: issue.url,
      state: String(issue.state ?? "open").toLowerCase(),
    };
  };

  return {
    addLabel,
    closeIssue,
    commentIssue,
    createSubIssue,
    dispatchWorkflow,
    ensureLabel,
    findPullRequest,
    issueStatus,
    removeLabel,
    viewIssue,
    viewer,
  };
};

export { createGitHub, defaultRun, numberFromUrl };
