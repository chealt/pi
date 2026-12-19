/**
 * Harness configuration: `{ model, thinking, tools: { allow, deny }, branchUpdate }`.
 *
 * Pure functions with no runtime dependencies, so a config can be merged,
 * validated and applied to a tool list anywhere. Loading a config file is
 * the runtime's job (see `loadHarnessConfig` in `@chealt/harness-cli`).
 */

const THINKING_LEVELS = Object.freeze(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

/** The custom entry type that records the harness config in a session. */
const HARNESS_CONFIG_ENTRY = "chealt-harness-config";

const CONFIG_KEYS = new Set(["model", "thinking", "tools", "branchUpdate"]);
const BRANCH_UPDATE_MODES = Object.freeze(["rebase", "merge"]);
const TOOLS_KEYS = new Set(["allow", "deny"]);

const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const validateToolList = (value, name, source) => {
  if (value === undefined) {
    return;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item === "")) {
    throw new Error(`${source}: tools.${name} must be an array of tool names`);
  }
};

/**
 * Check a config's shape and values. Returns the config; throws an error
 * naming `source` (a file path, for example) on the first problem.
 */
const validateHarnessConfig = (config, source = "harness config") => {
  if (config === undefined) {
    return {};
  }
  if (!isPlainObject(config)) {
    throw new Error(`${source} must be an object`);
  }
  for (const key of Object.keys(config)) {
    if (!CONFIG_KEYS.has(key)) {
      throw new Error(`${source}: unknown key "${key}"`);
    }
  }
  if (config.model !== undefined && (typeof config.model !== "string" || config.model === "")) {
    throw new Error(`${source}: model must be a model id or provider/model`);
  }
  if (config.thinking !== undefined && !THINKING_LEVELS.includes(config.thinking)) {
    throw new Error(`${source}: thinking must be one of ${THINKING_LEVELS.join(", ")}`);
  }
  if (
    config.branchUpdate !== undefined &&
    config.branchUpdate !== false &&
    !BRANCH_UPDATE_MODES.includes(config.branchUpdate)
  ) {
    throw new Error(`${source}: branchUpdate must be "rebase", "merge" or false`);
  }
  if (config.tools !== undefined) {
    if (!isPlainObject(config.tools)) {
      throw new Error(`${source}: tools must be an object`);
    }
    for (const key of Object.keys(config.tools)) {
      if (!TOOLS_KEYS.has(key)) {
        throw new Error(`${source}: unknown key "tools.${key}"`);
      }
    }
    validateToolList(config.tools.allow, "allow", source);
    validateToolList(config.tools.deny, "deny", source);
  }
  return config;
};

const definedEntries = (object) =>
  Object.fromEntries(Object.entries(object ?? {}).filter(([, value]) => value !== undefined));

/**
 * Merge configs left to right: a later config's `model`, `thinking`,
 * `branchUpdate`, `tools.allow` and `tools.deny` replace an earlier one's.
 * `undefined` values do not override.
 */
const mergeHarnessConfig = (...configs) => {
  const merged = {};
  for (const config of configs) {
    if (config === undefined) {
      continue;
    }
    const { tools, ...rest } = definedEntries(config);
    Object.assign(merged, rest);
    if (tools !== undefined) {
      merged.tools = { ...merged.tools, ...definedEntries(tools) };
    }
  }
  return merged;
};

/**
 * The tools to activate: the allow list (or `defaults` without one), minus
 * the deny list, restricted to `available` tool names.
 */
const filterToolNames = ({ available, defaults = available, tools = {} }) => {
  const known = new Set(available);
  const deny = new Set(tools.deny ?? []);
  const selected = tools.allow ?? defaults;
  return [...new Set(selected)].filter((name) => known.has(name) && !deny.has(name));
};

/** The tools config recorded last on the session's current branch. */
const persistedToolsConfig = (sessionManager) => {
  const entry = sessionManager
    .getBranch()
    .findLast((item) => item.type === "custom" && item.customType === HARNESS_CONFIG_ENTRY);
  return entry?.data?.tools;
};

export {
  BRANCH_UPDATE_MODES,
  HARNESS_CONFIG_ENTRY,
  THINKING_LEVELS,
  filterToolNames,
  mergeHarnessConfig,
  persistedToolsConfig,
  validateHarnessConfig,
};
