import { createAgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import { openDurableHarness } from "./harness.js";

const ONE_SESSION_MESSAGE =
  "The durable harness opens only new sessions here: use /new, or start chealt-harness with --session <id> to open another.";

/**
 * pi's `/resume`, `/fork`, `/clone` and `/import` open file-based sessions,
 * which a durable runtime cannot replace its session with. Cancel them
 * before pi tears the current session down. `/new` is allowed: the runtime
 * opens a new durable session in the same store.
 */
const durableSessionGuard = {
  name: "durable-session",
  factory: (pi) => {
    const refuse = (event, ctx) => {
      if (event.type === "session_before_switch" && event.reason === "new") {
        return undefined;
      }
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
 * `/new` replaces the runtime's session with a new durable session in the
 * same store; switching to any other session is refused
 * (`durableSessionGuard`). `harness` is the first session's harness. `InteractiveMode` binds extensions
 * itself, so this leaves them unbound.
 */
const createDurableRuntime = async (options = {}) => {
  const harness = await openDurableHarness({
    ...options,
    bindExtensions: false,
    extensionFactories: [...(options.extensionFactories ?? []), durableSessionGuard],
  });
  const asRuntime = (opened) => ({
    session: opened.session,
    services: opened.services,
    diagnostics: [],
    modelFallbackMessage: opened.modelFallbackMessage,
  });
  // A session pi asks for with `/new`: a new durable session in the same
  // store, configured from the same options (not the old session's).
  const openNew = (sessionStartEvent) =>
    openDurableHarness({
      ...options,
      sessionId: undefined,
      entries: undefined,
      resume: false,
      sessionStartEvent,
      bindExtensions: false,
      extensionFactories: [...(options.extensionFactories ?? []), durableSessionGuard],
    });
  try {
    const runtime = await createAgentSessionRuntime(
      async ({ sessionManager, sessionStartEvent }) => {
        if (sessionManager === harness.sessionManager) {
          return asRuntime(harness);
        }
        if (sessionStartEvent?.reason === "new") {
          return asRuntime(await openNew(sessionStartEvent));
        }
        throw new Error(ONE_SESSION_MESSAGE);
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
