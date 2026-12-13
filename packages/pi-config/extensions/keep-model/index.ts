/**
 * Keep model: a new session (`/new`, or the handoff extension) starts on the
 * model, provider and thinking level the previous session was using, instead
 * of falling back to the configured default.
 *
 * The old extension instance records the model on `session_shutdown` (reason
 * "new"); the new instance applies it on `session_start`, before any first
 * prompt is sent. The provider and id travel together, since the same id can
 * exist under several providers (such as the virtual `fallback/auto`).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type ThinkingLevel = ReturnType<ExtensionAPI["getThinkingLevel"]>;

/** The model to restore in the next session, shared across extension instances. */
const CARRY = Symbol.for("chealt.keep-model.model");
const carried = globalThis as {
  [CARRY]?: { provider: string; id: string; thinkingLevel: ThinkingLevel };
};

export default function (pi: ExtensionAPI) {
  pi.on("session_shutdown", async (event, ctx) => {
    delete carried[CARRY];
    if (event.reason !== "new" || !ctx.model) {
      return;
    }
    carried[CARRY] = {
      provider: ctx.model.provider,
      id: ctx.model.id,
      thinkingLevel: pi.getThinkingLevel(),
    };
  });

  pi.on("session_start", async (event, ctx) => {
    const carry = carried[CARRY];
    delete carried[CARRY];
    if (event.reason !== "new" || !carry) {
      return;
    }
    const model = ctx.modelRegistry.find(carry.provider, carry.id);
    if (!model) {
      ctx.ui.notify(`Keep model: ${carry.provider}/${carry.id} not found`, "warning");
      return;
    }
    if (!(await pi.setModel(model))) {
      ctx.ui.notify(`Keep model: no credentials for ${carry.provider}/${carry.id}`, "warning");
      return;
    }
    pi.setThinkingLevel(carry.thinkingLevel);
  });
}
