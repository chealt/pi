#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { openDurableHarness } from "../index.js";

const USAGE = `Usage: chealt-harness [options] [prompt]

Runs the pi coding agent in print mode on a durable session store.

Options:
  --db <path>         SQLite database
                      (default: <agent dir>/harness/harness.sqlite)
  --store <dir>       JSONL session directory, instead of SQLite
  --session <id>      Continue a session
  --resume            Continue a run a restart interrupted
  --approve           Trust the project's extensions and settings
  --model <id>        Model id, or provider/model
  --thinking <level>  off, minimal, low, medium, high, xhigh or max
  --agent-dir <dir>   Agent directory (default: ~/.pi/agent)
  --cwd <dir>         Project directory (default: the current one)
  --help              Show this help

With no prompt, starts an interactive session when standard input is a
terminal, and otherwise reads one prompt from standard input. A prompt
and --resume in the same run continue the interrupted run and then send
the prompt.
`;

const VALUE_FLAGS = new Set([
  "--db",
  "--store",
  "--session",
  "--model",
  "--thinking",
  "--agent-dir",
  "--cwd",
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

const readPrompt = (parsed) => {
  if (parsed.prompt !== "") {
    return parsed.prompt;
  }
  if (process.stdin.isTTY) {
    return "";
  }
  return readFileSync(0, "utf8").trim();
};

const runInteractive = async (harness) => {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  process.stderr.write("Type a prompt; /exit or Ctrl-D to leave.\n");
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
      if (text === "/exit" || text === "/quit") {
        break;
      }
      try {
        await harness.prompt(text);
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
      }
      process.stdout.write("\n");
    }
  } finally {
    readline.close();
  }
};

const streamText = (session) =>
  session.subscribe((event) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      process.stdout.write(event.assistantMessageEvent.delta);
    }
  });

const main = async () => {
  const parsed = parseArguments(process.argv.slice(2));
  if (parsed.help === true) {
    process.stdout.write(USAGE);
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
  const harness = await openDurableHarness({
    cwd: resolve(parsed.cwd ?? process.cwd()),
    agentDir: parsed["agent-dir"],
    databasePath: parsed.db,
    storeDirectory: parsed.store,
    sessionId: parsed.session,
    approve: parsed.approve,
    modelId: parsed.model,
    thinkingLevel: parsed.thinking,
    mode: "print",
  });
  const unsubscribe = streamText(harness.session);
  try {
    process.stderr.write(`session ${harness.sessionId}\n`);
    if (parsed.resume === true) {
      const result = await harness.resume();
      if (result.repaired.length > 0) {
        process.stderr.write(`repaired ${result.repaired.length} interrupted tool call(s)\n`);
      }
    }
    if (interactive) {
      await runInteractive(harness);
    } else if (prompt !== "") {
      await harness.prompt(prompt);
      process.stdout.write("\n");
    }
  } finally {
    unsubscribe();
    await harness.close();
  }
};

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
