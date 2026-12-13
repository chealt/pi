import { createAgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import { openDurableHarness } from "./harness.js";

const ONE_SESSION_MESSAGE =
  "The durable harness keeps one session per run: start a new chealt-harness, or pass --session <id>, to open another.";

/**
 * pi's `/new`, `/resume`, `/fork`, `/clone` and `/import` open file-based
 * sessions, which a durable runtime cannot replace its session with yet.
 * Cancel them before pi tears the current session down.
 */
const durableSessionGuard = {
  name: "durable-session",
  factory: (pi) => {
    const refuse = (_event, ctx) => {
      if (ctx.hasUI) {
        ctx.ui.notify(ONE_SESSION_MESSAGE, "warning");
      }
      return { cancel: true };
    };
    pi.on("session_before_switch", refuse);
    pi.on("session_before_fork", refuse);
  },
};

/**
 * The durable harness as a pi `AgentSessionRuntime`, for pi's own
 * `InteractiveMode`: the same TUI, commands, themes and extensions as pi,
 * on a session whose every entry is committed to the store, repaired after
 * a crash, and configured like `openDurableHarness`.
 *
 * Takes `openDurableHarness`'s options and resolves to `{ runtime, harness }`.
 * The runtime holds the one durable session; switching to another session
 * is refused (`durableSessionGuard`). `InteractiveMode` binds extensions
 * itself, so this leaves them unbound.
 */
const createDurableRuntime = async (options = {}) => {
  const harness = await openDurableHarness({
    ...options,
    bindExtensions: false,
    extensionFactories: [...(options.extensionFactories ?? []), durableSessionGuard],
  });
  try {
    const runtime = await createAgentSessionRuntime(
      async ({ sessionManager }) => {
        if (sessionManager !== harness.sessionManager) {
          throw new Error(ONE_SESSION_MESSAGE);
        }
        return {
          session: harness.session,
          services: harness.services,
          diagnostics: [],
          modelFallbackMessage: harness.modelFallbackMessage,
        };
      },
      {
        cwd: options.cwd,
        agentDir: harness.services.agentDir,
        sessionManager: harness.sessionManager,
      }
    );
    return { runtime, harness };
  } catch (error) {
    await harness.close();
    throw error;
  }
};

export { ONE_SESSION_MESSAGE, createDurableRuntime, durableSessionGuard };
