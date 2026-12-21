// semantic-release plugin: release a package when the workspace packages it
// depends on were released, even if no commit touched the package itself.
//
// semantic-release-monorepo only analyzes commits that change the package's
// directory, but rewrite-workspace-deps.mjs pins `workspace:` ranges to the
// versions current at publish time. Without this, a dependency release leaves
// the package's latest version pinned to the old one (docs/RELEASING.md).
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readWorkspaceVersions, rewriteWorkspaceDeps } from "./rewrite-workspace-deps.mjs";

// Fields that affect what installs with the package.
const DEP_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"];
const REGISTRY = "https://registry.npmjs.org";
// npm accepts a publish immediately but only serves the version a few minutes
// later. A release run that follows another package's release can therefore
// get a 404 for the version that release just published.
const REGISTRY_ATTEMPTS = 20;
const REGISTRY_RETRY_DELAY_MS = 30_000;

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** List the workspace dependencies whose published range differs from the one a release would pin now. */
const changedWorkspaceDeps = (pkg, published, versions) => {
  const next = rewriteWorkspaceDeps(pkg, versions);
  const changes = [];
  for (const field of DEP_FIELDS) {
    for (const [name, range] of Object.entries(pkg[field] ?? {})) {
      if (typeof range !== "string" || !range.startsWith("workspace:")) {
        continue;
      }
      const from = published[field]?.[name];
      const to = next[field][name];
      if (from !== to) {
        changes.push({ name, from, to });
      }
    }
  }
  return changes;
};

const fetchPublished = async (
  name,
  version,
  {
    request = fetch,
    attempts = REGISTRY_ATTEMPTS,
    retryDelayMs = REGISTRY_RETRY_DELAY_MS,
    logger,
  } = {}
) => {
  const url = `${REGISTRY}/${name.replace("/", "%2f")}/${version}`;
  for (let attempt = 1; ; attempt += 1) {
    const response = await request(url);
    if (response.ok) {
      return response.json();
    }
    if (response.status === 404 && attempt < attempts) {
      logger?.log(
        "%s@%s is not on the registry yet; retrying in %d seconds",
        name,
        version,
        retryDelayMs / 1000
      );
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      continue;
    }
    throw new Error(`${name}@${version}: registry responded ${response.status}`);
  }
};

// Only the last release's manifest matters, and analyzeCommits and
// generateNotes need the same answer.
let cached;
const dependencyChanges = async ({ cwd, lastRelease, logger }) => {
  if (!lastRelease?.version) {
    return [];
  }
  const key = `${cwd}@${lastRelease.version}`;
  if (cached?.key !== key) {
    const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
    const published = await fetchPublished(pkg.name, lastRelease.version, { logger });
    cached = {
      key,
      changes: changedWorkspaceDeps(pkg, published, readWorkspaceVersions(rootDir)),
    };
  }
  return cached.changes;
};

const analyzeCommits = async (_pluginConfig, context) => {
  const changes = await dependencyChanges(context);
  for (const { name, from, to } of changes) {
    context.logger.log("Workspace dependency %s changed from %s to %s", name, from, to);
  }
  return changes.length > 0 ? "patch" : null;
};

const generateNotes = async (_pluginConfig, context) => {
  const changes = await dependencyChanges(context);
  if (changes.length === 0) {
    return "";
  }
  const lines = changes.map(({ name, from, to }) => `* **${name}:** ${from ?? "none"} → ${to}`);
  return `### Dependencies\n\n${lines.join("\n")}`;
};

export { analyzeCommits, changedWorkspaceDeps, fetchPublished, generateNotes };
