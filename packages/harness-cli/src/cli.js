#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { forgetSyncCredentials, resolveSyncConfig } from "@chealt/harness-sync";
import { SqliteSessionStore, JsonlSessionStore } from "@chealt/harness-store";
import { resolveEncryptedSyncClient } from "@chealt/harness-sync/signal";
import { loginToSync } from "@chealt/harness-sync/login";
import { getAgentDir, InteractiveMode } from "@earendil-works/pi-coding-agent";
import { createHarnessLogger, openDurableHarness, openDurableRuntime } from "../index.js";
import { createAutosuggestExtension, createPromptHistory } from "./autosuggest.js";
import { createBrandingExtension } from "./branding.js";
import { continueJob } from "./continue.js";
import { MAX_REPOSITORIES, describeRepositories, findRepositories, runDaemon } from "./daemon.js";
import { installDaemon, uninstallDaemon } from "./daemon-service.js";
import { DEFAULT_DATABASE_PATH } from "./harness.js";
import { createHerdrExtension, withoutHerdrPiExtension } from "./herdr.js";
import { createRunnerClient, createRunnerExtension, runRunnerCommand } from "./runner.js";
import { createFooterExtension } from "./footer.js";
import { ShiftEnterTerminal } from "./shift-enter.js";
import { createUpdateBannerExtension } from "./update-banner.js";
import { createUpgradeAction, createUpgradeExtension } from "./upgrade.js";

const USAGE = `Usage: chealt-harness [options] [prompt]
       chealt-harness login [--url <url>]
       chealt-harness logout
       chealt-harness continue --job <id>
       chealt-harness daemon [install|uninstall] [--repo <dir,dir>] [--root <dir,dir>]
       chealt-harness runner list|add github|add bitbucket|add cloudflare|remove <id>|template <kind>

Runs the pi coding agent on a durable session store: pi's own TUI when
interactive, print mode with a prompt.

  login               Sign this machine in to sync: open the printed URL in
                      a browser, sign in with your passkey and approve the
                      code. The token is stored in the agent directory.
  logout              Forget the stored token
  continue --job <id> Run a job that continues a session on this runner:
                      claim it (leasing the session, so only this runner
                      writes to it), pull the session, resume it with the
                      job's prompt while renewing the lease, push it and
                      finish the job. Needs a signed-in machine or
                      CHEALT_SYNC_TOKEN.
  daemon              Keep this device available to continue sessions on:
                      report its presence to the sync server every 15 s
                      (a device that stops, sleeps or goes offline shows as
                      unavailable within 45 s) and run the jobs queued for
                      it with continue --job, in the clone of the session's
                      repository. Needs a device signed in with login.
                      The first report adds the device to your runners.
                      daemon install runs it in the background and at login
                      with the given options (a launchd agent on macOS, a
                      systemd user unit on Linux), daemon uninstall stops
                      and removes it.
  --repo <dir,dir>    The repositories the daemon offers (default: the
                      current directory)
  --root <dir,dir>    Offer every git clone up to 3 directories under each root
  runner              Manage the on-demand runners that continue sessions:
                      list them; add a GitHub Actions workflow (--repository
                      owner/name, --workflow <name>.yml or .yaml, default
                      chealt-continue.yml)
                      or a Bitbucket custom pipeline (--workspace,
                      --repository, --pipeline, default chealt-continue),
                      on --ref or the default branch; or a self-hosted
                      harness-store-do Worker (--url), named --label; remove
                      one by id; or print a kind's workflow or pipeline
                      template. Asks for what is missing and the provider
                      token (or reads $CHEALT_RUNNER_SECRET; the Worker's
                      HARNESS_TOKEN), which the cloud checks before saving;
                      prints the runner's own token for the CI secret
                      CHEALT_SYNC_TOKEN (the Worker's HARNESS_RUNNER_TOKEN),
                      and writes the template into --cwd (--write,
                      --no-write, or asks).

Options:
  --db <path>         SQLite database
                      (default: <agent dir>/harness/harness.sqlite)
  --store <dir>       JSONL session directory, instead of SQLite
  --session <id>      Continue a session
  --resume            Continue a run a restart interrupted
  --approve           Trust the project's extensions and settings
  --model <id>        Model id, or provider/model
  --thinking <level>  off, minimal, low, medium, high, xhigh or max
  --tools <a,b>       Only activate these tools
  --no-tools <a,b>    Do not activate these tools
  --config <path>     Harness config file (default: .pi/harness.json,
                      then <agent dir>/harness.json)
  --agent-dir <dir>   Agent directory (default: ~/.pi/agent)
  --cwd <dir>         Project directory (default: the current one)
  --output <file>     Write the last assistant reply to this file
  --no-sync           Start with sync off (/sync on turns it on)
  --url <url>         Sync server for login (default: $CHEALT_SYNC_URL, the
                      stored one, or the deployed harness-cloud), or the
                      Worker URL for runner add cloudflare
  --help              Show this help

With no prompt, starts pi's interactive TUI when standard input is a
terminal, and otherwise reads one prompt from standard input. A prompt
and --resume in the same run continue the interrupted run and then send
the prompt. In the TUI, the status bar shows sync, with a link to the
session in the web UI, and /sync shows it, switches it (/sync on, /sync
off), signs in or out (/sync login, /sync logout) and prints the link
(/sync ui). While the TUI is not talking to the cloud (sync off or
not signed in), it runs the web UI locally over this machine's sessions,
with a "UI (local)" link in the status bar and from /sync ui (it
needs Bun and the built packages/harness-ui). /upgrade installs the latest
@chealt/harness-cli in the background and restarts on the same session,
resuming it; /upgrade show-changes lists the releases the upgrade includes.
/new starts a new durable session in the same store; pi's
/resume, /fork, /clone and /import are refused (start chealt-harness
with --session <id> to open another session).

Sync is on by default: once this machine is signed in (\`chealt-harness
login\` or CHEALT_SYNC_TOKEN), the session is pushed to the sync server during
every turn (before each model request) and after every run. CHEALT_SYNC=off
or --no-sync starts with it off. Sync failures are logged and never fail
the run.

The model, thinking level and tools are recorded with the session, so
--session and --resume reopen with them; flags given then override them.
The writing style is read from the config file each time a session opens.
It is Simplified Technical English by default. Set \`simplifiedEnglish\` to
false in the config file to turn it off. The harness does not record it
with the session.
`;

const VALUE_FLAGS = new Set([
  "--db",
  "--store",
  "--session",
  "--model",
  "--thinking",
  "--tools",
  "--no-tools",
  "--config",
  "--agent-dir",
  "--cwd",
  "--output",
  "--url",
  "--job",
  "--repo",
  "--root",
  "--label",
  "--repository",
  "--workflow",
  "--workspace",
  "--pipeline",
  "--ref",
]);

const parseArguments = (argv) => {
  const parsed = { prompt: "", resume: false };
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
    } else if (argument === "--resume") {
      parsed.resume = true;
    } else if (argument === "--no-sync") {
      parsed.sync = false;
    } else if (argument === "--write" || argument === "--no-write") {
      parsed.write = argument === "--write";
    } else if (argument === "--approve") {
      parsed.approve = true;
    } else if (VALUE_FLAGS.has(argument)) {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new Error(`${argument} needs a value`);
      }
      parsed[argument.slice(2)] = value;
      index += 1;
    } else if (argument.startsWith("-")) {
      throw new Error(`Unknown option: ${argument}`);
    } else {
      positional.push(argument);
    }
  }
  parsed.prompt = positional.join(" ");
  parsed.positional = positional;
  return parsed;
};

const splitList = (value) =>
  value === undefined
    ? undefined
    : value
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name !== "");

const toolsFlags = (parsed) => {
  if (parsed.tools === undefined && parsed["no-tools"] === undefined) {
    return undefined;
  }
  return { allow: splitList(parsed.tools), deny: splitList(parsed["no-tools"]) };
};

const readPrompt = (parsed) => {
  if (parsed.prompt !== "") {
    return parsed.prompt;
  }
  if (process.stdin.isTTY) {
    return "";
  }
  return readFileSync(0, "utf8").trim();
};

const lastAssistantText = (harness) => {
  const messages = harness.sessionManager.buildSessionContext().messages;
  const assistant = messages.findLast((message) => message.role === "assistant");
  return (assistant?.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
};

const showCode = ({ userCode, verificationUriComplete }) =>
  process.stderr.write(
    `Open ${verificationUriComplete} in a browser, sign in with your passkey and approve the code ${userCode}\n`
  );

const login = async ({ agentDir, url }) => {
  const { path } = await loginToSync({ agentDir, url, onCode: showCode });
  process.stderr.write(`Signed in; the token is in ${path}\n`);
};

const openOptions = (parsed, agentDir) => ({
  cwd: resolve(parsed.cwd ?? process.cwd()),
  agentDir,
  databasePath: parsed.db,
  storeDirectory: parsed.store,
  sessionId: parsed.session,
  approve: parsed.approve,
  modelId: parsed.model,
  thinkingLevel: parsed.thinking,
  config: { tools: toolsFlags(parsed) },
  configPath: parsed.config,
  sync: parsed.sync,
});

/**
 * pi's own TUI on the durable session, with the harness extensions (the
 * sync status and `/sync`). pi's `InteractiveMode` exits the process when
 * the user quits, after its shutdown pushes the session one last time.
 */
const runInteractive = async (parsed, agentDir) => {
  // The harness pins its pi version, so pi's "run pi update" notice does not apply.
  process.env.PI_SKIP_VERSION_CHECK ??= "1";
  let getSession = () => undefined;
  // Before the harness opens and takes the token out of the environment.
  const initialRunnerClient = runnerClient(agentDir);
  const { runtime, harness } = await openDurableRuntime({
    ...openOptions(parsed, agentDir),
    resourceLoaderOptions: { extensionsOverride: withoutHerdrPiExtension },
    extensionFactories: [
      { name: "branding", factory: createBrandingExtension() },
      { name: "herdr", factory: createHerdrExtension({ valueFlags: VALUE_FLAGS }) },
      { name: "upgrade", factory: createUpgradeExtension({ valueFlags: VALUE_FLAGS }) },
      { name: "update-banner", factory: createUpdateBannerExtension() },
      {
        name: "runner",
        factory: createRunnerExtension({
          getClient: () => runnerClient(agentDir) ?? initialRunnerClient,
        }),
      },
      {
        name: "footer",
        factory: createFooterExtension({
          getSession: () => getSession(),
          upgrade: createUpgradeAction({ valueFlags: VALUE_FLAGS }),
        }),
      },
    ],
    // Suggestions as you type, from the prompts of every session in the store.
    storeExtensionFactories: [
      (store) => ({
        name: "autosuggest",
        factory: createAutosuggestExtension(createPromptHistory(store)),
      }),
    ],
  });
  getSession = () => runtime.session;
  const mode = new InteractiveMode(runtime, { terminal: new ShiftEnterTerminal() });
  if (parsed.resume === true) {
    // Continue the interrupted run on screen, once the TUI shows its events.
    await mode.init();
    harness.resume().catch((error) => {
      mode.showWarning?.(`Resume failed: ${error instanceof Error ? error.message : error}`);
    });
  }
  await mode.run();
};

/** The runners API of the signed-in cloud, or undefined when signed out. */
const runnerClient = (agentDir) => {
  const config = resolveSyncConfig({ agentDir });
  return config === undefined ? undefined : createRunnerClient(config);
};

/** `chealt-harness runner ...` (see `runner.js`). */
const runRunner = async (parsed, agentDir) => {
  const args = parsed.positional.slice(1);
  // Printing a template is local; the other commands need the signed-in cloud.
  const client = args[0] === "template" ? undefined : runnerClient(agentDir);
  if (args[0] !== "template" && client === undefined) {
    throw new Error("Sign in first: chealt-harness login");
  }
  const lines = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const text = await runRunnerCommand({
      args,
      options: {
        label: parsed.label,
        repository: parsed.repository,
        workflow: parsed.workflow,
        workspace: parsed.workspace,
        pipeline: parsed.pipeline,
        ref: parsed.ref,
        url: parsed.url,
        secret: process.env.CHEALT_RUNNER_SECRET || undefined,
        write: parsed.write ?? (process.stdin.isTTY ? undefined : false),
      },
      client,
      ask: (question) => lines.question(`${question} `),
      confirm: async (question) => /^y/i.test(await lines.question(`${question} [y/N] `)),
      cwd: resolve(parsed.cwd ?? process.cwd()),
    });
    process.stdout.write(`${text}\n`);
  } finally {
    lines.close();
  }
};

/** `chealt-harness continue --job <id>` (see `continue.js`). */
const runContinue = async (parsed, agentDir) => {
  if (parsed.job === undefined) {
    throw new Error("continue needs --job <id>");
  }
  // Before the harness opens and takes the token out of the environment.
  const config = resolveSyncConfig({ agentDir });
  const client = resolveEncryptedSyncClient({ agentDir });
  if (config === undefined || client === undefined) {
    throw new Error("Sign in first: chealt-harness login, or set CHEALT_SYNC_TOKEN");
  }
  const logger = createHarnessLogger();
  const job = await continueJob({
    jobId: parsed.job,
    url: config.url,
    token: config.token,
    client,
    openStore: () =>
      parsed.store === undefined
        ? new SqliteSessionStore(parsed.db ?? resolve(agentDir, DEFAULT_DATABASE_PATH))
        : new JsonlSessionStore(parsed.store),
    openHarness: ({ store, sessionId }) =>
      openDurableHarness({
        ...openOptions({ ...parsed, session: sessionId }, agentDir),
        store,
        mode: "print",
        logger,
      }),
    log: (line) => process.stderr.write(`${line}\n`),
  });
  process.stderr.write(`job ${job.id} ${job.state}\n`);
};

/** The daemon's `--repo` and `--root` directories, absolute; the current directory without either. */
const daemonDirectories = (parsed) => {
  const absolute = (value) => (splitList(value) ?? []).map((directory) => resolve(directory));
  const repos = absolute(parsed.repo);
  const roots = absolute(parsed.root);
  return repos.length + roots.length === 0
    ? { repos: [resolve(parsed.cwd ?? process.cwd())], roots }
    : { repos, roots };
};

/** `chealt-harness daemon install` (see `daemon-service.js`). */
const runDaemonInstall = (parsed, agentDir) => {
  // The service doesn't get this shell's environment, so only a stored
  // login signs it in.
  if (resolveSyncConfig({ agentDir, env: {} }) === undefined) {
    throw new Error("Sign this device in first: chealt-harness login");
  }
  const { repos, roots } = daemonDirectories(parsed);
  const flags = {
    repo: repos.join(","),
    root: roots.join(","),
    "agent-dir": resolve(agentDir),
    db: parsed.db && resolve(parsed.db),
    store: parsed.store && resolve(parsed.store),
    config: parsed.config && resolve(parsed.config),
    model: parsed.model,
    thinking: parsed.thinking,
  };
  return installDaemon({
    command: [
      process.execPath,
      resolve(process.argv[1]),
      "daemon",
      ...Object.entries(flags).flatMap(([flag, value]) => (value ? [`--${flag}`, value] : [])),
    ],
  });
};

/** `chealt-harness daemon` (see `daemon.js`). */
const runDaemonCommand = async (parsed, agentDir) => {
  const config = resolveSyncConfig({ agentDir });
  if (config === undefined) {
    throw new Error("Sign this device in first: chealt-harness login");
  }
  const { repos, roots } = daemonDirectories(parsed);
  const directories = [
    ...new Set([...repos, ...roots.flatMap((directory) => findRepositories(directory))]),
  ];
  if (directories.length > MAX_REPOSITORIES) {
    process.stderr.write(
      `Found ${directories.length} repositories; offering the first ${MAX_REPOSITORIES}\n`
    );
  }
  const repositories = await describeRepositories(directories.slice(0, MAX_REPOSITORIES));
  const passed = ["agent-dir", "db", "store", "model", "thinking", "config"].flatMap((flag) =>
    parsed[flag] === undefined ? [] : [`--${flag}`, parsed[flag]]
  );
  const controller = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"]) {
    process.once(name, () => controller.abort());
  }
  await runDaemon({
    url: config.url,
    token: config.token,
    host: hostname(),
    repositories,
    signal: controller.signal,
    runJob: (job) =>
      new Promise((done, fail) => {
        const child = spawn(
          process.execPath,
          [process.argv[1], "continue", "--job", job.id, "--cwd", job.cwd, ...passed],
          { cwd: job.cwd, stdio: "inherit" }
        );
        child.on("error", fail);
        child.on("exit", (code) =>
          code === 0 ? done() : fail(new Error(`continue exited with ${code}`))
        );
      }),
    log: (line) => process.stderr.write(`${line}\n`),
  });
};

const main = async () => {
  const parsed = parseArguments(process.argv.slice(2));
  if (parsed.help === true) {
    process.stdout.write(USAGE);
    return;
  }
  const agentDir = parsed["agent-dir"] ?? getAgentDir();
  if (parsed.prompt === "login") {
    await login({ agentDir, url: parsed.url });
    return;
  }
  if (parsed.prompt === "logout") {
    process.stderr.write(`Removed ${forgetSyncCredentials(agentDir)}\n`);
    return;
  }
  if (parsed.db !== undefined && parsed.store !== undefined) {
    throw new Error("Use either --db or --store, not both");
  }
  if (parsed.positional[0] === "runner") {
    await runRunner(parsed, agentDir);
    return;
  }
  if (parsed.prompt === "continue") {
    await runContinue(parsed, agentDir);
    return;
  }
  if (parsed.prompt === "daemon install") {
    process.stdout.write(`${runDaemonInstall(parsed, agentDir)}\n`);
    return;
  }
  if (parsed.prompt === "daemon uninstall") {
    process.stdout.write(`${uninstallDaemon()}\n`);
    return;
  }
  if (parsed.prompt === "daemon") {
    await runDaemonCommand(parsed, agentDir);
    return;
  }
  const prompt = readPrompt(parsed);
  const interactive = prompt === "" && process.stdin.isTTY;
  if (prompt === "" && !interactive && parsed.resume !== true) {
    process.stdout.write(USAGE);
    process.exitCode = 1;
    return;
  }
  if (interactive) {
    await runInteractive(parsed, agentDir);
    return;
  }
  const logger = createHarnessLogger();
  const harness = await openDurableHarness({
    ...openOptions(parsed, agentDir),
    mode: "print",
    logger,
  });
  try {
    process.stderr.write(`session ${harness.sessionId}\n`);
    if (parsed.resume === true) {
      await harness.resume();
    }
    if (prompt !== "") {
      await harness.prompt(prompt);
    }
    if (parsed.output !== undefined) {
      writeFileSync(parsed.output, `${lastAssistantText(harness)}\n`);
    }
  } finally {
    await harness.close();
  }
};

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
