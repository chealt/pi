import { HarnessObject } from "./harness-object.js";
import { createHarnessWorker } from "./worker.js";

const list = (value) =>
  String(value ?? "")
    .split(/[\s,]+/)
    .filter(Boolean);

/**
 * The deployable Worker (see `wrangler.jsonc`): sessions run on the model in
 * `HARNESS_MODEL`, with the tools in `HARNESS_TOOLS` (comma-separated; none
 * by default, as Workers have no shell and no persistent file system). API
 * keys come from the Worker's secrets (`ANTHROPIC_API_KEY`, …), which
 * `nodejs_compat` exposes as `process.env`.
 */
class Harness extends HarnessObject {
  constructor(ctx, env) {
    super(ctx, env, (bindings) => ({
      configDefaults: {
        model: bindings.HARNESS_MODEL || undefined,
        tools: { allow: list(bindings.HARNESS_TOOLS) },
      },
    }));
  }
}

export default createHarnessWorker();
export { Harness };
