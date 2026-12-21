// semantic-release plugin: release a package when the workspace packages it
// depends on were released, even if no commit touched the package itself.
//
// semantic-release-monorepo only analyzes commits that change the package's
// directory, but rewrite-workspace-deps.mjs pins `workspace:` ranges to the
// versions current at publish time. Without this, a dependency release leaves
// the package's latest version pinned to the old one (docs/RELEASING.md).
//
// The ranges the last release pinned are read from its tag's commit, not from
// the registry. npm accepts a publish immediately but serves the version only
// after a few minutes (docs/RELEASING.md), so fetching the last release's
// published manifest right after publishing it answers 404 and fails the run.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readWorkspaceVersions, rewriteWorkspaceDeps } from "./rewrite-workspace-deps.mjs";

// Fields that affect what installs with the package.
const DEP_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"];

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

/** Read a file from the repository at a commit. */
const readAt = (rootDir, ref, path) =>
  execFileSync("git", ["show", `${ref}:${path}`], { cwd: rootDir, encoding: "utf8" });

/** Map workspace package names to the versions they had at a commit. */
const workspaceVersionsAt = (rootDir, ref) => {
  const files = execFileSync("git", ["ls-tree", "-r", "--name-only", ref, "packages"], {
    cwd: rootDir,
    encoding: "utf8",
  }).split("\n");
  const versions = {};
  for (const file of files) {
    if (!/^packages\/[^/]+\/package\.json$/u.test(file)) {
      continue;
    }
    const pkg = JSON.parse(readAt(rootDir, ref, file));
    if (pkg.name && pkg.version) {
      versions[pkg.name] = pkg.version;
    }
  }
  return versions;
};

/**
 * The manifest the release at `ref` published: its `package.json` with the
 * `workspace:` ranges pinned to the workspace versions at that commit, exactly
 * as rewrite-workspace-deps.mjs did before publishing.
 */
const publishedManifest = (rootDir, packageDir, ref) => {
  const path = relative(rootDir, packageDir).split(sep).join("/");
  const pkg = JSON.parse(readAt(rootDir, ref, `${path}/package.json`));
  return rewriteWorkspaceDeps(pkg, workspaceVersionsAt(rootDir, ref));
};

// Only the last release's manifest matters, and analyzeCommits and
// generateNotes need the same answer.
let cached;
const dependencyChanges = async ({ cwd, lastRelease }) => {
  const ref = lastRelease?.gitTag ?? lastRelease?.gitHead;
  if (!lastRelease?.version || !ref) {
    return [];
  }
  const key = `${cwd}@${ref}`;
  if (cached?.key !== key) {
    const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
    const published = publishedManifest(rootDir, cwd, ref);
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

export { analyzeCommits, changedWorkspaceDeps, generateNotes, publishedManifest };
