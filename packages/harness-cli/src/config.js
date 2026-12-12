import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { mergeHarnessConfig, validateHarnessConfig } from "@chealt/harness-core";

const PROJECT_CONFIG_PATH = ".pi/harness.json";
const AGENT_CONFIG_PATH = "harness.json";

const readConfigFile = (path) => {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read harness config ${path}: ${error.message}`);
  }
  return validateHarnessConfig(parsed, path);
};

/**
 * Load the harness config file. With `path`, that file (which must exist);
 * otherwise `<agentDir>/harness.json` overridden by the project's
 * `.pi/harness.json`, each if present.
 */
const loadHarnessConfig = ({ cwd, agentDir, path } = {}) => {
  if (path !== undefined) {
    return readConfigFile(resolve(cwd ?? ".", path));
  }
  const candidates = [
    agentDir === undefined ? undefined : join(agentDir, AGENT_CONFIG_PATH),
    cwd === undefined ? undefined : join(cwd, PROJECT_CONFIG_PATH),
  ].filter((candidate) => candidate !== undefined && existsSync(candidate));
  return mergeHarnessConfig(...candidates.map(readConfigFile));
};

export { AGENT_CONFIG_PATH, PROJECT_CONFIG_PATH, loadHarnessConfig };
