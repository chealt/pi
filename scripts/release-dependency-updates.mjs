// semantic-release plugin: release a package when the workspace packages it
// depends on were released, even if no commit touched the package itself.
//
// semantic-release-monorepo only analyzes commits that change the package's
// directory, but rewrite-workspace-deps.mjs pins `workspace:` ranges to the
// versions current at publish time. Without this, a dependency release leaves
// the package's latest version pinned to the old one (docs/RELEASING.md).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readWorkspaceVersions, rewriteWorkspaceDeps } from "./rewrite-workspace-deps.mjs";

// Fields that affect what installs with the package.
const DEP_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"];

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** List the workspace dependencies whose pinned range differs from the one a release would pin now. */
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

/** Read a file from a git revision, or undefined when it was not there yet. */
const readAtRevision = (repoRoot, revision, path) => {
  try {
    return execFileSync("git", ["show", `${revision}:${path}`], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
};

const readManifestAt = (repoRoot, revision, packageDir) => {
  const path = relative(resolve(repoRoot), resolve(repoRoot, packageDir)).split(sep).join("/");
  const manifest = readAtRevision(repoRoot, revision, `${path ? `${path}/` : ""}package.json`);
  try {
    return manifest === undefined ? undefined : JSON.parse(manifest);
  } catch {
    return undefined;
  }
};

/** Map workspace package names to the versions they had at a git revision. */
const workspaceVersionsAt = (repoRoot, revision) => {
  let directories;
  try {
    directories = execFileSync("git", ["ls-tree", "--name-only", `${revision}:packages`], {
      cwd: repoRoot,
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
  } catch {
    return {};
  }
  const versions = {};
  for (const directory of directories) {
    const manifest = readManifestAt(repoRoot, revision, resolve(repoRoot, "packages", directory));
    if (manifest?.name && manifest.version) {
      versions[manifest.name] = manifest.version;
    }
  }
  return versions;
};

// The registry does not serve a version right after it was published (npm
// returns 404 for a few minutes), and the release that follows a dependency's
// release needs the ranges its own last release pinned. Rewriting the package
// manifest at the last release tag with the dependency versions at that tag
// gives exactly those ranges, without waiting for the registry.
const publishedManifest = (cwd, revision, repoRoot = rootDir) => {
  const repoDir = resolve(repoRoot);
  const packageDir = relative(repoDir, resolve(cwd));
  const manifest = readManifestAt(repoDir, revision, packageDir);
  if (manifest === undefined) {
    return undefined;
  }
  try {
    return rewriteWorkspaceDeps(manifest, workspaceVersionsAt(repoDir, revision));
  } catch {
    return undefined;
  }
};

// Only the last release's manifest matters, and analyzeCommits and
// generateNotes need the same answer.
let cached;
const dependencyChanges = async (context, repoRoot = rootDir) => {
  const { cwd, lastRelease } = context;
  if (!lastRelease?.version) {
    return [];
  }
  const repoDir = resolve(repoRoot);
  const revision = lastRelease.gitTag ?? lastRelease.version;
  const key = `${repoDir}@${cwd}@${revision}`;
  if (cached?.key !== key) {
    const pkg = JSON.parse(readFileSync(resolve(cwd, "package.json"), "utf8"));
    const published = publishedManifest(cwd, revision, repoDir);
    if (published === undefined) {
      context.logger?.log?.(
        "No manifest for %s at %s; not releasing for dependency updates.",
        pkg.name,
        revision
      );
    }
    cached = {
      key,
      changes:
        published === undefined
          ? []
          : changedWorkspaceDeps(pkg, published, readWorkspaceVersions(repoDir)),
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

export {
  analyzeCommits,
  changedWorkspaceDeps,
  dependencyChanges,
  generateNotes,
  publishedManifest,
};
