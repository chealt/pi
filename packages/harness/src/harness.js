import { join } from "node:path";
import {
  createAgentSessionFromServices,
  createAgentSessionServices,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  getAgentDir,
  ProjectTrustStore,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { DurableSessionManager } from "./durable-session-manager.js";
import { needsResume, repairInterruptedToolCalls } from "./repair.js";
import { SqliteSessionStore } from "./sqlite-store.js";
import { JsonlSessionStore } from "./store.js";

const DEFAULT_DATABASE_PATH = "harness/harness.sqlite";
const DEFAULT_STORE_DIRECTORY = "harness/sessions";

const resolveModel = async (modelRuntime, options) => {
  if (options.model !== undefined) {
    return options.model;
  }
  if (options.modelId === undefined) {
    return undefined;
  }
  const separator = options.modelId.indexOf("/");
  if (separator > 0) {
    const provider = options.modelId.slice(0, separator);
    const id = options.modelId.slice(separator + 1);
    const model = modelRuntime.getModel(provider, id);
    if (model !== undefined) {
      return model;
    }
  } else {
    const available = await modelRuntime.getAvailable();
    const model = available.find((candidate) => candidate.id === options.modelId);
    if (model !== undefined) {
      return model;
    }
  }
  throw new Error(`No model matches "${options.modelId}"`);
};

const createStore = (options, agentDir) => {
  if (options.store !== undefined) {
    return options.store;
  }
  if (options.storeDirectory !== undefined) {
    return new JsonlSessionStore(options.storeDirectory);
  }
  return new SqliteSessionStore(options.databasePath ?? join(agentDir, DEFAULT_DATABASE_PATH));
};

const builtinExtensionFactories = (options) => {
  if (options.builtinExtensions === false) {
    return [];
  }
  return [createCodemodeExtension(), createToolSearchExtension(), createMcpExtension()];
};

/**
 * Open the default pi coding-agent harness on a durable session store.
 *
 * Everything the default harness has is here: the same built-in tools,
 * project and global resources (extensions, skills, prompt templates,
 * AGENTS.md, settings), the same model runtime and compaction. The session
 * manager commits each entry to the store before returning, so a crash
 * leaves a transcript the next process can reopen.
 *
 * Pass the `sessionId` a previous harness returned to continue it, and
 * `resume: true` to continue a run that was interrupted. `resume()` can be
 * called explicitly instead.
 */
const openDurableHarness = async (options = {}) => {
  const cwd = options.cwd ?? process.cwd();
  const agentDir = options.agentDir ?? getAgentDir();
  const logger = options.logger;
  const store = createStore(options, agentDir);
  const sessionManager = new DurableSessionManager({
    cwd,
    store,
    sessionId: options.sessionId,
    entries: options.entries,
  });
  logger?.log?.(`opening session ${sessionManager.getSessionId()}`);
  // Repair before the agent builds its context from the manager, so the
  // repaired result is part of the transcript the run continues from.
  let pendingRepair = repairInterruptedToolCalls(sessionManager);
  if (pendingRepair.length > 0) {
    logger?.log?.(`repaired ${pendingRepair.length} interrupted tool call(s)`);
  }
  const trustStore = new ProjectTrustStore(agentDir);
  const projectTrusted = options.approve ?? trustStore.get(cwd) ?? false;
  const settingsManager =
    options.settingsManager ?? SettingsManager.create(cwd, agentDir, { projectTrusted });
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    modelRuntime: options.modelRuntime,
    modelRuntimeSignal: options.modelRuntimeSignal,
    settingsManager,
    resourceLoaderReloadOptions: options.resourceLoaderReloadOptions,
    extensionFlagValues: options.extensionFlagValues,
    resourceLoaderOptions: {
      ...options.resourceLoaderOptions,
      extensionFactories: [
        ...(options.resourceLoaderOptions?.extensionFactories ?? []),
        ...builtinExtensionFactories(options),
        ...(options.extensionFactories ?? []),
      ],
    },
  });
  const model = await resolveModel(services.modelRuntime, options);
  const created = await createAgentSessionFromServices({
    services,
    sessionManager,
    model,
    thinkingLevel: options.thinkingLevel,
    scopedModels: options.scopedModels,
    tools: options.tools,
    excludeTools: options.excludeTools,
    noTools: options.noTools,
    customTools: options.customTools,
    sessionStartEvent: options.sessionStartEvent,
  });
  const session = created.session;
  await session.bindExtensions({ mode: options.mode ?? "print", ...options.bindings });
  const unsubscribeLogger =
    logger?.event === undefined ? undefined : session.subscribe(logger.event);

  let resuming;
  const resume = () => {
    if (resuming !== undefined) {
      return resuming;
    }
    resuming = (async () => {
      const repaired = pendingRepair;
      pendingRepair = [];
      if (!needsResume(sessionManager)) {
        return { repaired, resumed: false };
      }
      if (session.isStreaming) {
        await session.waitForIdle();
      }
      logger?.log?.("resuming the interrupted run");
      await session.agent.continue();
      await session.agent.waitForIdle();
      return { repaired, resumed: true };
    })().finally(() => {
      resuming = undefined;
    });
    return resuming;
  };

  const close = async () => {
    await resuming;
    unsubscribeLogger?.();
    logger?.end?.();
    session.dispose();
    store.close?.();
  };

  const prompt = (text, promptOptions) => {
    if (resuming !== undefined) {
      throw new Error("Wait for resume() to finish before prompting");
    }
    return session.prompt(text, promptOptions);
  };

  if (options.resume === true) {
    try {
      await resume();
    } catch (error) {
      await close();
      throw error;
    }
  }

  return {
    session,
    sessionManager,
    store,
    services,
    sessionId: sessionManager.getSessionId(),
    modelFallbackMessage: created.modelFallbackMessage,
    resume,
    close,
    prompt,
  };
};

export { DEFAULT_DATABASE_PATH, DEFAULT_STORE_DIRECTORY, openDurableHarness };
