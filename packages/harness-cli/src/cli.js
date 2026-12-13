#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { forgetSyncCredentials } from "@chealt/harness-sync";
import { loginToSync } from "@chealt/harness-sync/login";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { createHarnessLogger, openDurableHarness } from "../index.js";

const USAGE = `Usage: chealt-harness [options] [prompt]
       chealt-harness login [--url <url>]
       chealt-harness logout

Runs the pi coding agent in print mode on a durable session store.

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

With no prompt, starts an interactive session when standard input is a
terminal, and otherwise reads one prompt from standard input. A prompt
and --resume in the same run continue the interrupted run and then send
the prompt. In the interactive session, /help lists its commands:
/sync, /sync on, /sync off, /login, /logout and /exit.

Sync is on by default: once this machine is signed in (\`chealt-harness
login\`, CHEALT_SYNC_TOKEN, or on GitHub Actions the workflow's OIDC token
with CHEALT_SYNC_URL), the session is pushed to the sync server after
every prompt. CHEALT_SYNC=off or --no-sync starts with it off. Sync
failures are logged and never fail the run.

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

const COMMANDS = `Commands:
  /sync        Show whether sync is on and signed in
  /sync on     Push this session to the sync server after every prompt
  /sync off    Stop pushing it
  /login       Sign this machine in to sync with a passkey in the browser
  /logout      Forget this machine's sync token
  /exit        Leave (also /quit or Ctrl-D)
`;

const showCode = ({ userCode, verificationUriComplete }) =>
  process.stderr.write(
    `Open ${verificationUriComplete} in a browser, sign in with your passkey and approve the code ${userCode}\n`
  );

const login = async ({ agentDir, url }) => {
  const { path } = await loginToSync({ agentDir, url, onCode: showCode });
  process.stderr.write(`Signed in; the token is in ${path}\n`);
};

const describeSync = ({ enabled, url, signedIn }) => {
  const where = url === undefined ? "" : ` to ${url}`;
  if (!enabled) {
    return "Sync is off; /sync on turns it on.";
  }
  return signedIn
    ? `Sync is on${where}.`
    : `Sync is on, but this machine is not signed in${where}: /login, or /sync off.`;
};

/** The interactive session's slash commands. Resolves to false to leave. */
const runCommand = async (text, harness, context) => {
  const [command, argument] = text.split(/\s+/);
  if (command === "/exit" || command === "/quit") {
    return false;
  }
  if (command === "/help") {
    process.stderr.write(COMMANDS);
  } else if (command === "/sync" && (argument === "on" || argument === "off")) {
    await harness.setSync(argument === "on");
    process.stderr.write(`${describeSync(harness.syncState())}\n`);
  } else if (command === "/sync" && argument === undefined) {
    process.stderr.write(`${describeSync(harness.syncState())}\n`);
  } else if (command === "/login") {
    await login(context);
    await harness.sync();
  } else if (command === "/logout") {
    process.stderr.write(`Removed ${forgetSyncCredentials(context.agentDir)}\n`);
  } else {
    process.stderr.write(`Unknown command ${text}. ${COMMANDS}`);
  }
  return true;
};

const runInteractive = async (harness, context) => {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  process.stderr.write("Type a prompt; /help for commands, /exit or Ctrl-D to leave.\n");
  const state = harness.syncState();
  if (state.enabled && !state.signedIn) {
    process.stderr.write(`${describeSync(state)}\n`);
  }
  try {
    for (;;) {
      let line;
      try {
        line = await readline.question("> ");
      } catch {
        break;
      }
      const text = line.trim();
      if (text === "") {
        continue;
      }
      try {
        if (text.startsWith("/")) {
          if (!(await runCommand(text, harness, context))) {
            break;
          }
        } else {
          await harness.prompt(text);
        }
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
      }
    }
  } finally {
    readline.close();
  }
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
  const logger = createHarnessLogger();
  const harness = await openDurableHarness({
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
    mode: "print",
    sync: parsed.sync,
    logger,
  });
  try {
    process.stderr.write(`session ${harness.sessionId}\n`);
    if (parsed.resume === true) {
      await harness.resume();
    }
    if (interactive) {
      await runInteractive(harness, { agentDir, url: parsed.url });
    } else if (prompt !== "") {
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
