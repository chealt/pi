/**
 * Runners: where a session continues (harness-cloud README: Runners and
 * jobs). `chealt-harness runner list|add|remove` and the TUI's `/runner`
 * manage the on-demand GitHub Actions and Bitbucket Pipelines runners over
 * the cloud's `/v1/runners` API, and write the workflow or pipeline that
 * runs `chealt-harness continue --job <id>`. They also register a
 * self-hosted harness-store-do Worker (`cloudflare`) by its URL and token.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const KINDS = Object.freeze(["github", "bitbucket", "cloudflare"]);
/** The kinds with a workflow or pipeline template. */
const TEMPLATE_KINDS = Object.freeze(["github", "bitbucket"]);
const SUBCOMMANDS = Object.freeze(["list", "add", "remove"]);

const GITHUB_WORKFLOW_PATH = ".github/workflows/chealt-continue.yml";
const BITBUCKET_PIPELINE_PATH = "bitbucket-pipelines.yml";
const DEFAULT_WORKFLOW = "chealt-continue.yml";
const DEFAULT_PIPELINE = "chealt-continue";

/** The GitHub Actions workflow the cloud dispatches with a `job_id` input. */
const githubWorkflow =
  () => `# Continues chealt-harness sessions on demand: the chealt cloud starts this
# workflow with a job id. Set up with \`chealt-harness runner add github\`.
# Secrets: CHEALT_SYNC_TOKEN (the runner's token) and your model provider's
# API key. Variable (optional): CHEALT_SYNC_URL, for a self-hosted cloud.
name: chealt continue

on:
  workflow_dispatch:
    inputs:
      job_id:
        description: The chealt-harness job to run
        required: true

permissions:
  contents: read

concurrency:
  group: chealt-continue-\${{ inputs.job_id }}

jobs:
  continue:
    runs-on: ubuntu-latest
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - name: Continue the session
        run: npx --yes @chealt/harness-cli continue --job "$JOB_ID" --approve
        env:
          JOB_ID: \${{ inputs.job_id }}
          CHEALT_SYNC_TOKEN: \${{ secrets.CHEALT_SYNC_TOKEN }}
          CHEALT_SYNC_URL: \${{ vars.CHEALT_SYNC_URL }}
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
          OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
`;

/** The Bitbucket custom pipeline the cloud runs with a `CHEALT_JOB_ID` variable. */
const bitbucketPipeline = (
  name = DEFAULT_PIPELINE
) => `# Continues chealt-harness sessions on demand: the chealt cloud runs this
# custom pipeline with a job id. Set up with \`chealt-harness runner add
# bitbucket\`. Secured repository variables: CHEALT_SYNC_TOKEN (the runner's
# token) and your model provider's API key, such as ANTHROPIC_API_KEY;
# optionally CHEALT_SYNC_URL, for a self-hosted cloud.
pipelines:
  custom:
    ${name}:
      - variables:
          - name: CHEALT_JOB_ID
      - step:
          name: Continue the session
          image: node:24
          max-time: 60
          script:
            - npx --yes @chealt/harness-cli continue --job "$CHEALT_JOB_ID" --approve
`;

/** The `/v1/runners` API of the cloud at `url`, with a device token. */
const createRunnerClient = ({ url, token, fetch = globalThis.fetch }) => {
  const call = async (path, { method = "GET", body } = {}) => {
    const response = await fetch(`${url.replace(/\/+$/, "")}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.error ?? `HTTP ${response.status}`);
    }
    return result;
  };
  return {
    list: () => call("/v1/runners"),
    add: (runner) => call("/v1/runners", { method: "POST", body: runner }),
    remove: (id) => call(`/v1/runners/${encodeURIComponent(id)}`, { method: "DELETE" }),
  };
};

const describeTarget = ({ kind, config }) => {
  if (kind === "github") {
    return `${config.repository} ${config.workflow}${config.ref ? `@${config.ref}` : ""}`;
  }
  if (kind === "bitbucket") {
    return `${config.workspace}/${config.repository} ${config.pipeline}${config.ref ? `@${config.ref}` : ""}`;
  }
  if (kind === "cloudflare") {
    return config.url;
  }
  return config.tokenId ?? "";
};

/** One line per runner: id, kind, name, target and availability. */
const formatRunners = (runners) =>
  runners.length === 0
    ? "No runners. Add one with: chealt-harness runner add github|bitbucket|cloudflare"
    : runners
        .map(
          (runner) =>
            `${runner.id}  ${runner.kind.padEnd(10)} ${runner.label}  ${describeTarget(runner)}${
              runner.available === false ? `  (unavailable: ${runner.reason ?? "unknown"})` : ""
            }`
        )
        .join("\n");

/** What to do after adding a runner: where its token and template go. */
const setupSteps = (runner, { templatePath, wroteTemplate } = {}) => {
  const where =
    runner.kind === "github"
      ? `the repository's Actions secrets (gh secret set ${runner.tokenSecret} --repo ${runner.config.repository})`
      : runner.kind === "cloudflare"
        ? `the Worker's secrets (wrangler secret put ${runner.tokenSecret})`
        : `the repository's secured Pipelines variables`;
  const templateCommand =
    runner.kind === "github"
      ? "chealt-harness runner template github"
      : `chealt-harness runner template bitbucket${runner.config.pipeline === DEFAULT_PIPELINE ? "" : ` --pipeline ${runner.config.pipeline}`}`;
  return [
    `Added runner ${runner.id} (${runner.kind}: ${describeTarget(runner)}).`,
    ...(runner.token === undefined
      ? []
      : [
          `Store this token as ${runner.tokenSecret} in ${where}; it is shown only once:`,
          `  ${runner.token}`,
        ]),
    runner.kind === "cloudflare"
      ? "The Worker also needs the HARNESS_CLOUD binding and your model provider's API key (see the harness-store-do README)."
      : "Also add your model provider's API key (such as ANTHROPIC_API_KEY) there.",
    templatePath === undefined
      ? ""
      : wroteTemplate
        ? `Wrote ${templatePath}: commit and push it to the runner's branch.`
        : `${templatePath} exists: add the ${runner.kind === "github" ? "workflow" : `\`${runner.config.pipeline}\` custom pipeline`} from \`${templateCommand}\`.`,
  ]
    .filter((line) => line !== "")
    .join("\n");
};

/** Where a GitHub workflow goes: its configured filename under `.github/workflows`. */
const githubWorkflowPath = (workflow = DEFAULT_WORKFLOW) => `.github/workflows/${workflow}`;

/** The template for a kind, and where it goes in the repository. */
const template = (kind, { pipeline, workflow } = {}) =>
  kind === "github"
    ? { path: githubWorkflowPath(workflow), content: githubWorkflow() }
    : { path: BITBUCKET_PIPELINE_PATH, content: bitbucketPipeline(pipeline) };

/** Write the template into `cwd` unless the file exists. Resolves to whether it wrote. */
const writeTemplate = (cwd, { path, content }) => {
  const target = join(cwd, path);
  if (existsSync(target)) {
    return false;
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  return true;
};

/**
 * The runner to add from `options` (`kind`, `label`, `repository`,
 * `workflow`, `workspace`, `pipeline`, `ref`, `url`, `secret`), asking `ask(question,
 * { secret })` for what is missing. Throws when a required value is empty.
 */
const collectRunner = async (options, ask) => {
  const value = async (name, question, fallback) => {
    const given = options[name] ?? (await ask(question, { secret: name === "secret" })) ?? "";
    const trimmed = String(given).trim();
    if (trimmed === "" && fallback === undefined) {
      throw new Error(`${question.replace(/[:?]\s*$/, "")} is required`);
    }
    return trimmed === "" ? fallback : trimmed;
  };
  const { kind } = options;
  if (!KINDS.includes(kind)) {
    throw new Error(`Runner kind must be one of ${KINDS.join(", ")}`);
  }
  if (kind === "cloudflare") {
    const url = await value("url", "Runner Worker URL (https://…):");
    const secret = await value("secret", "The Worker's HARNESS_TOKEN:");
    const label = await value("label", `Name (${new URL(url).host}):`, new URL(url).host);
    return { kind, label, config: { url }, secret };
  }
  if (kind === "github") {
    const repository = await value("repository", "GitHub repository (owner/name):");
    const workflow = await value(
      "workflow",
      `Workflow file (${DEFAULT_WORKFLOW}):`,
      DEFAULT_WORKFLOW
    );
    const ref = await value("ref", "Branch (the default branch):", "");
    const secret = await value(
      "secret",
      "Fine-grained token with Actions: Read and write on the repository:"
    );
    const label = await value("label", `Name (${repository}):`, repository);
    return {
      kind,
      label,
      config: { repository, workflow, ...(ref === "" ? {} : { ref }) },
      secret,
    };
  }
  const workspace = await value("workspace", "Bitbucket workspace:");
  const repository = await value("repository", "Bitbucket repository:");
  const pipeline = await value(
    "pipeline",
    `Custom pipeline (${DEFAULT_PIPELINE}):`,
    DEFAULT_PIPELINE
  );
  const ref = await value("ref", "Branch (the main branch):", "");
  const secret = await value(
    "secret",
    "Repository access token with Repository: Read and Pipelines: Write:"
  );
  const label = await value(
    "label",
    `Name (${workspace}/${repository}):`,
    `${workspace}/${repository}`
  );
  return {
    kind,
    label,
    config: { workspace, repository, pipeline, ...(ref === "" ? {} : { ref }) },
    secret,
  };
};

/**
 * `runner list|add|remove|template`, shared by the CLI and `/runner`.
 * `client` is `createRunnerClient`'s; `ask` prompts for missing values;
 * `confirm(question)` asks whether to write the template into `cwd`
 * (`options.write` answers it up front). Resolves to the text to show.
 */
const runRunnerCommand = async ({ args, options = {}, client, ask, confirm, cwd }) => {
  const [subcommand = "list", ...rest] = args;
  if (subcommand === "list") {
    return formatRunners(await client.list());
  }
  if (subcommand === "template") {
    const [kind] = rest;
    if (!TEMPLATE_KINDS.includes(kind)) {
      throw new Error(`Usage: runner template ${TEMPLATE_KINDS.join("|")}`);
    }
    return template(kind, options).content;
  }
  if (subcommand === "remove") {
    const [id] = rest;
    if (id === undefined) {
      throw new Error("Usage: runner remove <id>");
    }
    await client.remove(id);
    return `Removed runner ${id}; its token no longer works.`;
  }
  if (subcommand === "add") {
    const runner = await collectRunner({ ...options, kind: rest[0] ?? options.kind }, ask);
    const added = await client.add(runner);
    if (!TEMPLATE_KINDS.includes(runner.kind)) {
      return setupSteps(added);
    }
    const file = template(runner.kind, runner.config);
    const write = options.write ?? (await confirm?.(`Write ${file.path} in ${cwd}?`)) ?? false;
    return setupSteps(added, {
      templatePath: write ? file.path : undefined,
      wroteTemplate: write ? writeTemplate(cwd, file) : false,
    });
  }
  throw new Error(`Usage: runner ${[...SUBCOMMANDS, "template"].join("|")}`);
};

/**
 * The TUI's `/runner [list|add github|add bitbucket|add cloudflare|remove <id>]`.
 * `getClient()` answers the runner client, or undefined when signed out.
 */
const createRunnerExtension =
  ({ getClient }) =>
  (pi) => {
    pi.registerCommand("runner", {
      description:
        "Runners that continue sessions: /runner list|add github|add bitbucket|add cloudflare|remove <id>",
      getArgumentCompletions: (prefix) => {
        const items = SUBCOMMANDS.flatMap((name) =>
          name === "add" ? KINDS.map((kind) => `add ${kind}`) : [name]
        )
          .filter((name) => name.startsWith(prefix))
          .map((name) => ({ value: name, label: name }));
        return items.length > 0 ? items : null;
      },
      handler: async (rawArgs, ctx) => {
        const args = String(rawArgs ?? "")
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        const client = getClient();
        if (client === undefined && args[0] !== "template") {
          ctx.ui.notify("Sign in first: /sync login", "error");
          return;
        }
        try {
          let kind = args[0] === "add" ? args[1] : undefined;
          if (args[0] === "add" && kind === undefined) {
            kind = await ctx.ui.select("Runner kind:", [...KINDS]);
            if (kind === undefined) {
              return;
            }
          }
          const text = await runRunnerCommand({
            args: args[0] === "add" ? ["add", kind] : args,
            client,
            ask: (question) => ctx.ui.input(question, ""),
            confirm: (question) => ctx.ui.confirm("Runner template", question),
            cwd: ctx.cwd,
          });
          ctx.ui.notify(text, "info");
        } catch (error) {
          ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
        }
      },
    });
  };

export {
  BITBUCKET_PIPELINE_PATH,
  GITHUB_WORKFLOW_PATH,
  bitbucketPipeline,
  createRunnerClient,
  createRunnerExtension,
  formatRunners,
  githubWorkflow,
  runRunnerCommand,
};
