#!/usr/bin/env node
// Check that a package works as published, before it is published: pack it,
// install the tarball into an empty project (dependencies come from the
// registry at the versions the package pins, workspace packages from local
// tarballs), then resolve every export of
// the package and every bare import in the files it ships. Resolving does not
// run any module, so runtime-specific code (bun:, DOM) is fine.
//
// Catches a release that pins a dependency version without an entry point it
// imports (ERR_PACKAGE_PATH_NOT_EXPORTED) or forgets a file in "files".
//
// Usage: verify-packed.mjs [packageDir]. Run it after rewrite-workspace-deps.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readWorkspaceVersions, rewriteWorkspaceDeps } from "./rewrite-workspace-deps.mjs";

// import.meta.resolve with a parent URL needs this flag; re-run with it.
if (!process.execArgv.includes("--experimental-import-meta-resolve")) {
  try {
    execFileSync(
      process.execPath,
      ["--experimental-import-meta-resolve", ...process.argv.slice(1)],
      { stdio: "inherit" }
    );
  } catch (error) {
    process.exit(error.status ?? 1);
  }
  process.exit(0);
}

const packageDir = resolve(process.argv[2] ?? ".");
const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "verify-packed-"));
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packagesDir = join(rootDir, "packages");

const IMPORT_PATTERN =
  /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|(?:^|[\s;])import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gmu;
const SOURCE_EXTENSIONS = /\.(?:js|mjs|astro)$/u;

const isBare = (specifier) =>
  !specifier.startsWith(".") && !specifier.startsWith("/") && !/^[a-z]+:/u.test(specifier);

const isBuiltin = (specifier) => builtinModules.includes(specifier.split("/")[0]);

const listFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

// A range refers to the workspace version when it is a `workspace:` range (the
// manifest may not be rewritten yet), or the exact, caret or tilde range on
// that version that rewrite-workspace-deps.mjs writes.
const refersToWorkspaceVersion = (range, version) =>
  range.startsWith("workspace:") ||
  range === version ||
  range === `^${version}` ||
  range === `~${version}`;

// npm accepts a publish immediately but serves the new version only after some
// delay, so a release that follows its dependency's release would have to wait
// for the registry. Instead, pack every workspace package the package depends
// on (directly or transitively) and install those tarballs alongside it: they
// are the versions the package pins, built from the same commit as the ones
// just published. Other dependencies still come from the registry.
const packWorkspaceDeps = () => {
  const dirs = new Map();
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    const file = join(packagesDir, entry.name, "package.json");
    if (entry.isDirectory() && existsSync(file)) {
      dirs.set(JSON.parse(readFileSync(file, "utf8")).name, join(packagesDir, entry.name));
    }
  }
  const versions = readWorkspaceVersions(rootDir);
  const tarballs = [];
  const seen = new Set([pkg.name]);
  const queue = [pkg];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const [name, range] of Object.entries(current.dependencies ?? {})) {
      if (seen.has(name) || !dirs.has(name)) {
        continue;
      }
      seen.add(name);
      const dir = dirs.get(name);
      const manifest = join(dir, "package.json");
      const original = readFileSync(manifest, "utf8");
      const pinned = rewriteWorkspaceDeps(JSON.parse(original), versions);
      if (!refersToWorkspaceVersion(range, pinned.version)) {
        // Pinned to a version other than the workspace one: use the registry.
        continue;
      }
      try {
        writeFileSync(manifest, `${JSON.stringify(pinned, null, 2)}\n`);
        tarballs.push(pack(dir));
      } finally {
        writeFileSync(manifest, original);
      }
      queue.push(pinned);
    }
  }
  return tarballs;
};

const pack = (dir) =>
  execFileSync("npm", ["pack", "--silent", "--pack-destination", work], {
    cwd: dir,
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .at(-1);

const installPacked = (tarballs) => {
  const result = spawnSync(
    "npm",
    [
      "install",
      // Check the registry instead of trusting a dependency's stale metadata
      // in npm's local cache.
      "--prefer-online",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--loglevel=error",
      ...tarballs.map((tarball) => join(work, tarball)),
    ],
    { cwd: work, encoding: "utf8" }
  );
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return false;
  }
  return true;
};

try {
  const tarball = pack(packageDir);
  const depTarballs = packWorkspaceDeps();
  writeFileSync(
    join(work, "package.json"),
    JSON.stringify({ name: "verify-packed", private: true })
  );

  if (installPacked([...depTarballs, tarball])) {
    const installed = join(work, "node_modules", pkg.name);
    const failures = [];
    const check = (specifier, parentFile) => {
      try {
        import.meta.resolve(specifier, pathToFileURL(parentFile).href);
      } catch (error) {
        failures.push(
          `${specifier} from ${parentFile.slice(installed.length + 1)}: ${error.message}`
        );
      }
    };

    // Every non-wildcard export, as a consumer would import it.
    const exportKeys =
      typeof pkg.exports === "object" && pkg.exports !== null
        ? Object.keys(pkg.exports).filter((key) => key.startsWith("."))
        : ["."];
    for (const key of exportKeys.filter((key) => !key.includes("*"))) {
      check(key === "." ? pkg.name : `${pkg.name}/${key.slice(2)}`, join(work, "index.js"));
    }

    // Every bare import in the shipped sources.
    let imports = 0;
    for (const file of listFiles(installed).filter(
      (file) => !file.slice(installed.length).includes("/node_modules/")
    )) {
      if (!SOURCE_EXTENSIONS.test(file)) {
        continue;
      }
      for (const match of readFileSync(file, "utf8").matchAll(IMPORT_PATTERN)) {
        const specifier = match[1] ?? match[2] ?? match[3];
        if (isBare(specifier) && !isBuiltin(specifier)) {
          imports += 1;
          check(specifier, file);
        }
      }
    }

    if (failures.length > 0) {
      console.error(`${pkg.name}: ${failures.length} import(s) do not resolve as published:`);
      for (const failure of failures) {
        console.error(`  ${failure}`);
      }
      process.exitCode = 1;
    } else {
      console.log(
        `${pkg.name}: ${exportKeys.length} export(s) and ${imports} import(s) resolve as published.`
      );
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
