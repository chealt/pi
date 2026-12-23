#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { forgetSyncCredentials } from "@chealt/harness-sync";
import { loginToSync } from "@chealt/harness-sync/login";
import { getAgentDir, InteractiveMode } from "@earendil-works/pi-coding-agent";
import { createHarnessLogger, openDurableHarness, openDurableRuntime } from "../index.js";
import { createAutosuggestExtension, createPromptHistory } from "./autosuggest.js";
import { createBrandingExtension } from "./branding.js";
import { createFooterExtension } from "./footer.js";
import { ShiftEnterTerminal } from "./shift-enter.js";
import { createUpdateBannerExtension } from "./update-banner.js";
import { createUpgradeAction, createUpgradeExtension } from "./upgrade.js";

const USAGE = `Usage: chealt-harness [options] [prompt]
       chealt-harness login [--url <url>]
       chealt-harness logout

Runs the pi coding agent on a durable session store: pi's own TUI when
interactive, print mode with a prompt.

  login               Sign this machine in to sync: open the printed URL in
                      a browser, sign in with your passkey and approve the
                      code. The token is stored in the agent directory.
  logout              Forget the stored token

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
                      stored one, or the deployed harness-cloud)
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
  const { runtime, harness } = await openDurableRuntime({
    ...openOptions(parsed, agentDir),
    extensionFactories: [
      { name: "branding", factory: createBrandingExtension() },
      { name: "upgrade", factory: createUpgradeExtension({ valueFlags: VALUE_FLAGS }) },
      { name: "update-banner", factory: createUpdateBannerExtension() },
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
