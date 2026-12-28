import { createConnection } from "node:net";
import { basename } from "node:path";
import { waitsForUser } from "@chealt/harness-store";
import { restartArguments } from "./upgrade.js";

/** The name herdr shows, and the command that starts the harness again. */
const AGENT = "chealt-harness";
const TOKENS = ["model", "thinking", "context"];
const RETRY_TIMEOUTS = [500, 1500];
const QUIT_TIMEOUTS = [500];

// herdr's limits on a resume command. It drops the whole report of one that
// breaks them, so such a command is left out instead.
const MAX_RESUME_ARGUMENTS = 64;
const MAX_RESUME_BYTES = 8 * 1024;
// oxlint-disable-next-line no-control-regex
const UNSUPPORTED_ARGUMENT = /['\u0000-\u001f\u007f-\u009f]/u;

/** The herdr pane this process runs in, or `null` outside herdr. */
const herdrPane = (env = process.env, platform = process.platform) => {
  const { HERDR_ENV, HERDR_PANE_ID: paneId, HERDR_SOCKET_PATH: path } = env;
  if (HERDR_ENV !== "1" || !paneId || !path) {
    return null;
  }
  return { paneId, socketPath: platform === "win32" ? `\\\\.\\pipe\\${path}` : path };
};

const attempt = (socketPath, request, timeout) =>
  new Promise((resolve) => {
    const socket = createConnection(socketPath);
    const timer = setTimeout(() => finish(false), timeout);
    const finish = (delivered) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(delivered);
    };
    socket.on("error", () => finish(false));
    socket.on("end", () => finish(false));
    socket.on("data", () => finish(true));
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
  });

/** Send one request to herdr's socket: whether it answered. Never rejects. */
const sendToHerdr = async (socketPath, request, timeouts = RETRY_TIMEOUTS) => {
  for (const timeout of timeouts) {
    if (await attempt(socketPath, request, timeout)) {
      return true;
    }
  }
  return false;
};

/** The command that reopens the session, or `undefined` when herdr can't run it. */
const resumeCommand = (options) => {
  const command = [AGENT, ...restartArguments(options)];
  const supported =
    command.length <= MAX_RESUME_ARGUMENTS &&
    Buffer.byteLength(command.join(" ")) <= MAX_RESUME_BYTES &&
    !command.some((argument) => UNSUPPORTED_ARGUMENT.test(argument));
  return supported ? command : undefined;
};

/**
 * Reports to one pane, in order and one at a time. Only the latest state and
 * metadata are sent: ones replaced while a report is in flight are dropped,
 * and so are ones herdr already has.
 */
const createReporter = ({ paneId, socketPath, send, now }) => {
  // herdr ignores a report whose number isn't higher than the last one of the
  // same source, also across sessions and processes.
  let seq = now() * 1000;
  const pending = new Map();
  const delivered = new Map();
  let flushing = false;

  const request = (method, params, timeouts) => {
    seq += 1;
    return send(
      socketPath,
      { id: `${AGENT}:${seq}`, method, params: { pane_id: paneId, source: AGENT, seq, ...params } },
      timeouts
    );
  };
  const flush = async () => {
    if (flushing) {
      return;
    }
    flushing = true;
    while (pending.size > 0) {
      const [method, params] = pending.entries().next().value;
      pending.delete(method);
      const body = JSON.stringify(params);
      if (delivered.get(method) !== body) {
        delivered.delete(method);
        if (await request(method, params)) {
          delivered.set(method, body);
        }
      }
    }
    flushing = false;
  };
  return {
    report: (method, params) => {
      pending.set(method, params);
      void flush();
    },
    /** Clear everything reported, for when the user quits. */
    release: async () => {
      pending.clear();
      await Promise.all([
        request(
          "pane.report_metadata",
          {
            clear_title: true,
            clear_state_labels: true,
            tokens: Object.fromEntries(TOKENS.map((name) => [name, null])),
          },
          QUIT_TIMEOUTS
        ),
        request("pane.release_agent", { agent: AGENT }, QUIT_TIMEOUTS),
      ]);
    },
  };
};

/**
 * Shows the TUI as an agent in herdr (https://herdr.dev), when it runs in a
 * herdr pane:
 *
 * - its state: `working` during a run or a compaction, `blocked` while a
 *   dialog is open or the last reply asks the user something, else `idle`
 *   (which herdr shows as done until the pane is viewed);
 * - the command that reopens the session after herdr restarts;
 * - the session's name as the title, a "compacting" label, and the `model`,
 *   `thinking` and `context` tokens.
 *
 * Like herdr's own pi extension, it also takes `herdr:blocked` events
 * (`{ active, label }`) from other extensions.
 */
const createHerdrExtension =
  ({
    pane = herdrPane(),
    argv = process.argv.slice(2),
    valueFlags,
    send = sendToHerdr,
    now = Date.now,
  } = {}) =>
  (pi) => {
    if (pane === null) {
      return;
    }
    const reporter = createReporter({ ...pane, send, now });
    let started = false;
    let running = false;
    let compacting = false;
    let asking = false;
    let dialog;
    let blocks = [];
    let session = {};

    const currentState = () => {
      const block = dialog ?? blocks.at(-1);
      if (block !== undefined) {
        return { state: "blocked", message: block.label };
      }
      if (running || compacting) {
        return { state: "working" };
      }
      return asking ? { state: "blocked", message: "Waiting for your answer" } : { state: "idle" };
    };
    const reportState = () => {
      if (started) {
        reporter.report("pane.report_agent", { agent: AGENT, ...currentState(), ...session });
      }
    };
    const reportMetadata = (ctx) => {
      if (!started) {
        return;
      }
      const title = pi.getSessionName();
      const percent = ctx.getContextUsage()?.percent;
      reporter.report("pane.report_metadata", {
        ...(title ? { title } : { clear_title: true }),
        ...(compacting
          ? { state_labels: { working: "compacting" } }
          : { clear_state_labels: true }),
        tokens: {
          model: ctx.model?.id ?? null,
          thinking: pi.getThinkingLevel() ?? null,
          context: typeof percent === "number" ? `${Math.round(percent)}%` : null,
        },
      });
    };
    const onChange = (event, update) =>
      pi.on(event, (data, ctx) => {
        update(data, ctx);
        reportState();
        reportMetadata(ctx);
      });

    onChange("session_start", (_event, ctx) => {
      // Only the TUI is on the pane's screen.
      started = ctx.mode === "tui";
      if (!started) {
        return;
      }
      const sessionId = ctx.sessionManager.getSessionId();
      session = {
        agent_session_id: sessionId,
        resume_argv: resumeCommand({ argv, sessionId, cwd: ctx.cwd, valueFlags }),
      };
      // A reload can replace this extension during a run.
      running = !ctx.isIdle();
      asking = waitsForUser(ctx.sessionManager.getBranch());
    });
    onChange("agent_start", () => {
      running = true;
      asking = false;
    });
    // A run settles after its retries and queued prompts. One continued with
    // --resume runs outside pi's prompt loop: it only ends, already idle.
    for (const event of ["agent_end", "agent_settled"]) {
      onChange(event, (_event, ctx) => {
        running = !ctx.isIdle();
        asking = waitsForUser(ctx.sessionManager.getBranch());
      });
    }
    onChange("ui_prompt_start", ({ title }) => (dialog = { label: title }));
    onChange("ui_prompt_end", () => (dialog = undefined));
    onChange("session_before_compact", () => (compacting = true));
    onChange("session_compact", () => (compacting = false));
    onChange("session_compact_failed", () => (compacting = false));
    for (const event of [
      "turn_end",
      "model_select",
      "thinking_level_select",
      "session_info_changed",
    ]) {
      pi.on(event, (_event, ctx) => reportMetadata(ctx));
    }
    pi.events.on("herdr:blocked", (data) => {
      blocks = data?.active ? [...blocks, { label: data.label }] : blocks.slice(0, -1);
      reportState();
    });
    pi.on("session_shutdown", async ({ reason }) => {
      const release = started && reason === "quit";
      // A replaced session's extension must not report over the new one's.
      started = false;
      if (release) {
        await reporter.release();
      }
    });
  };

/**
 * Leaves out the extension `herdr integration install pi` puts in the agent
 * directory the harness shares with pi: it would report the harness as `pi`,
 * with a session pi can't open, over this one's reports.
 */
const withoutHerdrPiExtension = (result) => ({
  ...result,
  extensions: result.extensions.filter(
    ({ path }) => !/^herdr-agent-state\.[jt]s$/.test(basename(path))
  ),
});

export {
  AGENT,
  createHerdrExtension,
  herdrPane,
  resumeCommand,
  sendToHerdr,
  withoutHerdrPiExtension,
};
