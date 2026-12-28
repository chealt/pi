import { DEFAULT_COMPACTION_SETTINGS } from "@earendil-works/pi-coding-agent";

/** Context size, in tokens, above which a session compacts by default. */
const DEFAULT_COMPACTION_LIMIT = 250_000;

/** The model whose context window is being checked, per settings manager. */
const checkedModels = new WeakMap();

const setsReserveTokens = (settings, model) => {
  const compaction = settings.compaction;
  const override = compaction?.modelOverrides?.[`${model?.provider}/${model?.id}`];
  return (override?.reserveTokens ?? compaction?.reserveTokens) !== undefined;
};

const limitReserveTokens = (settingsManager) => {
  if (checkedModels.has(settingsManager)) {
    return;
  }
  checkedModels.set(settingsManager, undefined);
  const getReserveTokens = settingsManager.getCompactionReserveTokens.bind(settingsManager);
  settingsManager.getCompactionReserveTokens = (model) => {
    const reserveTokens = getReserveTokens(model);
    const checked = checkedModels.get(settingsManager);
    if (
      checked === undefined ||
      // Also true for a value set with applyOverrides().
      reserveTokens !== DEFAULT_COMPACTION_SETTINGS.reserveTokens ||
      setsReserveTokens(settingsManager.getGlobalSettings(), model) ||
      setsReserveTokens(settingsManager.getProjectSettings(), model)
    ) {
      return reserveTokens;
    }
    return Math.max(reserveTokens, checked.contextWindow - DEFAULT_COMPACTION_LIMIT);
  };
};

/**
 * Compact `session` once its context exceeds `DEFAULT_COMPACTION_LIMIT`,
 * unless the user's settings set `reserveTokens` for the selected model.
 *
 * pi has no absolute limit, only `reserveTokens`: the free tokens, relative
 * to the context window, below which it compacts. So the limit becomes a
 * reserve that depends on the window. pi resolves the settings for the
 * selected model but, when that is a virtual one, compares them with the
 * window of the physical model it routes to. A reserve computed from the
 * virtual model's window could exceed the physical one and compact on every
 * request, so this wraps pi's two (private) threshold checks to learn which
 * model they check. Both read the settings before their first `await`, so
 * sessions can share a settings manager.
 */
const applyDefaultCompactionLimit = (session) => {
  const { settingsManager } = session;
  limitReserveTokens(settingsManager);

  const checking = (model, check) => {
    checkedModels.set(settingsManager, model);
    try {
      return check();
    } finally {
      checkedModels.set(settingsManager, undefined);
    }
  };

  // Before a request.
  const exceedsThreshold = session._exceedsCompactionThreshold.bind(session);
  session._exceedsCompactionThreshold = (model, ...rest) =>
    checking(model, () => exceedsThreshold(model, ...rest));

  // After a run, and before a prompt.
  const checkCompaction = session._checkCompaction.bind(session);
  session._checkCompaction = (message, ...rest) =>
    checking(session._modelForMessage(message) ?? session.model, () =>
      checkCompaction(message, ...rest)
    );
};

export { applyDefaultCompactionLimit };
