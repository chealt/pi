#!/usr/bin/env node
// Replace `workspace:` dependency ranges in a package.json with the current
// versions of the referenced workspace packages, so `npm publish` ships
// installable dependencies. Usage: rewrite-workspace-deps.mjs [packageDir]
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

/** Map workspace package names to versions from <root>/packages/*. */
const readWorkspaceVersions = (rootDir) => {
  const versions = {};
  const packagesDir = join(rootDir, "packages");
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const file = join(packagesDir, entry.name, "package.json");
    if (!existsSync(file)) {
      continue;
    }
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    if (pkg.name && pkg.version) {
      versions[pkg.name] = pkg.version;
    }
  }
  return versions;
};

/** Return a copy of pkg with every `workspace:` range replaced by a real version. */
const rewriteWorkspaceDeps = (pkg, versions) => {
  const out = structuredClone(pkg);
  for (const field of DEP_FIELDS) {
    const deps = out[field];
    if (!deps) {
      continue;
    }
    for (const [name, range] of Object.entries(deps)) {
      if (typeof range !== "string" || !range.startsWith("workspace:")) {
        continue;
      }
      const version = versions[name];
      if (!version) {
        throw new Error(`No workspace package found for ${name} (${range})`);
      }
      const spec = range.slice("workspace:".length);
      if (spec === "*" || spec === "") {
        deps[name] = version;
      } else if (spec === "^" || spec === "~") {
        deps[name] = `${spec}${version}`;
      } else {
        deps[name] = spec;
      }
    }
  }
  return out;
};

const rewritePackageDir = (packageDir, rootDir) => {
  const file = join(packageDir, "package.json");
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  const next = rewriteWorkspaceDeps(pkg, readWorkspaceVersions(rootDir));
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return next;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  rewritePackageDir(resolve(process.argv[2] ?? process.cwd()), rootDir);
}

export { readWorkspaceVersions, rewritePackageDir, rewriteWorkspaceDeps };
