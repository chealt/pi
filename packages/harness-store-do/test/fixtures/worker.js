import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { HarnessObject } from "../../src/harness-object.js";
import { createHarnessWorker } from "../../src/worker.js";

/**
 * The faux model's script, from `env.FAUX_RESPONSES`: a JSON array of
 * strings (an answer) and `{ tool, args }` (a tool call).
 */
const responses = (script) =>
  JSON.parse(script ?? "[]").map((step) =>
    typeof step === "string"
      ? fauxAssistantMessage(step)
      : fauxAssistantMessage(fauxToolCall(step.tool, step.args ?? {}), { stopReason: "toolUse" })
  );

/** A tool that never returns, so a test can evict the object mid-call. */
const waitTool = {
  name: "wait",
  label: "Wait",
  description: "Waits forever.",
  parameters: { type: "object", properties: {} },
  execute: () => new Promise(() => {}),
};

const testOptions = async (env) => {
  const faux = fauxProvider({ models: [{ id: "plain" }] });
  faux.setResponses(responses(env.FAUX_RESPONSES));
  const agentDir = env.AGENT_DIR ?? "/tmp/pi-agent";
  const modelRuntime = await ModelRuntime.create({
    modelsPath: null,
    authPath: `${agentDir}/auth.json`,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  return {
    configDefaults: { model: `${faux.getModel().provider}/plain`, tools: { allow: ["wait"] } },
    retryMs: 50,
    harnessOptions: {
      agentDir,
      modelRuntime,
      builtinExtensions: false,
      customTools: [waitTool],
      resourceLoaderOptions: {
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
      },
    },
  };
};

class TestHarness extends HarnessObject {
  constructor(ctx, env) {
    super(ctx, env, testOptions);
  }
}

export default createHarnessWorker();
export { TestHarness, testOptions };
