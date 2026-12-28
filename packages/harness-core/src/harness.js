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
import { applyDefaultCompactionLimit } from "./compaction.js";
import { DurableSessionManager } from "./durable-session-manager.js";
import {
  filterToolNames,
  HARNESS_CONFIG_ENTRY,
  mergeHarnessConfig,
  persistedToolsConfig,
  validateHarnessConfig,
} from "./config.js";
import { needsResume, repairInterruptedToolCalls } from "./repair.js";
import { withSimplifiedEnglish } from "./simplified-english.js";

const resolveModelId = async (modelRuntime, modelId) => {
  if (modelId === undefined) {
    return undefined;
  }
  const separator = modelId.indexOf("/");
  if (separator > 0) {
    const provider = modelId.slice(0, separator);
    const id = modelId.slice(separator + 1);
    const model = modelRuntime.getModel(provider, id);
    if (model !== undefined) {
      return model;
    }
  } else {
    const available = await modelRuntime.getAvailable();
    const model = available.find((candidate) => candidate.id === modelId);
    if (model !== undefined) {
      return model;
    }
  }
  throw new Error(`No model matches "${modelId}"`);
};

const lastBranchEntry = (sessionManager, type) =>
  sessionManager.getBranch().findLast((entry) => entry.type === type);

const sameTools = (left, right) => JSON.stringify(left ?? {}) === JSON.stringify(right ?? {});

const assertThinkingSupported = (session, thinking) => {
  if (thinking === undefined) {
    return;
  }
  const available = session.getAvailableThinkingLevels();
  if (!available.includes(thinking)) {
    const model =
      session.model === undefined ? "no model" : `${session.model.provider}/${session.model.id}`;
    throw new Error(
      `Thinking level "${thinking}" is not supported by ${model}; use one of ${available.join(", ")}`
    );
  }
};

const builtinExtensionFactories = (options) => {
  if (options.builtinExtensions === false) {
    return [];
  }
  return [
    { name: "codemode", factory: createCodemodeExtension() },
    { name: "tool-search", factory: createToolSearchExtension() },
    { name: "mcp", factory: createMcpExtension() },
  ];
};

/**
 * Open the default pi coding-agent harness on a durable session store.
 *
 * Everything the default harness has is here: the same built-in tools,
 * project and global resources (extensions, skills, prompt templates,
 * AGENTS.md, settings), the same model runtime and compaction (except that
 * it starts at 250k tokens by default, see `compaction.js`). The session
 * manager commits each entry to the store before returning, so a crash
 * leaves a transcript the next process can reopen.
 *
 * Pass the `sessionId` a previous harness returned to continue it, and
 * `resume: true` to continue a run that was interrupted. `resume()` can be
 * called explicitly instead.
 *
 * This is the runtime-agnostic core: it uses no file system or process APIs
 * of its own, so `cwd` and a `SessionStore` must be injected. The Node/Bun
 * defaults (`process.cwd()`, a SQLite or JSONL store) live in
 * `@chealt/harness-cli` and the `@chealt/harness` umbrella.
 */
const openDurableHarness = async (options = {}) => {
  const { cwd, store } = options;
  if (typeof cwd !== "string" || cwd === "") {
    throw new Error("openDurableHarness needs a cwd");
  }
  if (store === undefined) {
    throw new Error("openDurableHarness needs a store");
  }
  const agentDir = options.agentDir ?? getAgentDir();
  const logger = options.logger;
  // Explicit options win over the session's recorded config, which wins
  // over the defaults (a config file).
  const explicit = mergeHarnessConfig(
    validateHarnessConfig(options.config, "config option"),
    validateHarnessConfig(
      { model: options.modelId, thinking: options.thinkingLevel },
      "modelId/thinkingLevel option"
    )
  );
  const defaults = validateHarnessConfig(options.configDefaults, "config defaults");
  const simplifiedEnglish = explicit.simplifiedEnglish ?? defaults.simplifiedEnglish ?? true;
  const sessionManager = new DurableSessionManager({
    cwd,
    store,
    sessionId: options.sessionId,
    entries: options.entries,
    resolveCommit: options.resolveCommit,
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
      ...(simplifiedEnglish
        ? withSimplifiedEnglish(options.resourceLoaderOptions)
        : options.resourceLoaderOptions),
      extensionFactories: [
        ...(options.resourceLoaderOptions?.extensionFactories ?? []),
        ...builtinExtensionFactories(options),
        ...(options.extensionFactories ?? []),
      ],
    },
  });
  const hasModelEntry = lastBranchEntry(sessionManager, "model_change") !== undefined;
  const hasThinkingEntry = lastBranchEntry(sessionManager, "thinking_level_change") !== undefined;
  const recordedTools = persistedToolsConfig(sessionManager);
  const model =
    options.model ??
    (await resolveModelId(
      services.modelRuntime,
      explicit.model ?? (hasModelEntry ? undefined : defaults.model)
    ));
  const thinking = explicit.thinking ?? (hasThinkingEntry ? undefined : defaults.thinking);
  let toolsConfig = mergeHarnessConfig(
    { tools: recordedTools ?? defaults.tools },
    { tools: explicit.tools }
  ).tools;
  const created = await createAgentSessionFromServices({
    services,
    sessionManager,
    model,
    thinkingLevel: thinking,
    scopedModels: options.scopedModels,
    tools: options.tools,
    excludeTools: options.excludeTools,
    noTools: options.noTools,
    customTools: options.customTools,
    sessionStartEvent: options.sessionStartEvent,
  });
  const session = created.session;
  applyDefaultCompactionLimit(session);
  // pi's InteractiveMode binds extensions itself, with its UI context.
  if (options.bindExtensions !== false) {
    await session.bindExtensions({ mode: options.mode ?? "print", ...options.bindings });
  }
  const defaultToolNames = session.getActiveToolNames();

  const applyTools = () => {
    session.setActiveToolsByName(
      filterToolNames({
        available: session.getAllTools().map((tool) => tool.name),
        defaults: defaultToolNames,
        tools: toolsConfig,
      })
    );
  };

  // Record what this open selected, so the next open restores it. pi
  // records the first selection of a new session, but not an explicit
  // override on a session that already has one.
  const recordConfig = () => {
    if (session.model !== undefined) {
      const recorded = lastBranchEntry(sessionManager, "model_change");
      if (recorded?.provider !== session.model.provider || recorded?.modelId !== session.model.id) {
        sessionManager.appendModelChange(session.model.provider, session.model.id);
      }
    }
    if (
      lastBranchEntry(sessionManager, "thinking_level_change")?.thinkingLevel !==
      session.thinkingLevel
    ) {
      sessionManager.appendThinkingLevelChange(session.thinkingLevel);
    }
    if (!sameTools(persistedToolsConfig(sessionManager), toolsConfig)) {
      sessionManager.appendCustomEntry(HARNESS_CONFIG_ENTRY, { tools: toolsConfig ?? {} });
    }
  };

  try {
    assertThinkingSupported(session, thinking);
    applyTools();
    recordConfig();
  } catch (error) {
    session.dispose();
    throw error;
  }

  const getConfig = () => ({
    model:
      session.model === undefined ? undefined : `${session.model.provider}/${session.model.id}`,
    thinking: session.thinkingLevel,
    tools: { ...toolsConfig },
  });

  /**
   * Change the model, thinking level or tools between turns. The change is
   * recorded in the session, so a later open restores it.
   */
  const configure = async (update) => {
    validateHarnessConfig(update, "configure()");
    if (update.simplifiedEnglish !== undefined) {
      throw new Error("Set simplifiedEnglish when the harness opens, not with configure()");
    }
    if (session.isStreaming || resuming !== undefined) {
      throw new Error("Change the config between turns, not during one");
    }
    if (update.model !== undefined) {
      await session.setModel(await resolveModelId(services.modelRuntime, update.model));
    }
    if (update.thinking !== undefined) {
      assertThinkingSupported(session, update.thinking);
      session.setThinkingLevel(update.thinking);
    }
    if (update.tools !== undefined) {
      // A tools update replaces the whole tools config, so omitting
      // `allow` returns to the default tools.
      toolsConfig = mergeHarnessConfig({ tools: update.tools }).tools;
      applyTools();
    }
    recordConfig();
    return getConfig();
  };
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
    configure,
    getConfig,
  };
};

export { openDurableHarness };
