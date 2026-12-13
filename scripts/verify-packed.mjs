#!/usr/bin/env node
// Check that a package works as published, before it is published: pack it,
// install the tarball into an empty project (dependencies come from the
// registry, at the versions the package pins), then resolve every export of
// the package and every bare import in the files it ships. Resolving does not
// run any module, so runtime-specific code (bun:, DOM) is fine.
//
// Catches a release that pins a dependency version without an entry point it
// imports (ERR_PACKAGE_PATH_NOT_EXPORTED) or forgets a file in "files".
//
// Usage: verify-packed.mjs [packageDir]. Run it after rewrite-workspace-deps.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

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

// npm accepts a publish immediately but serves the new version only after some
// delay ("being processed and may take a few minutes to become available"), so
// a release that follows its dependency's release can see ETARGET. Wait that
// out, since the version is coming; any other failure is real.
const INSTALL_ATTEMPTS = 40;
const INSTALL_RETRY_DELAY_MS = 15_000;

const sleep = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const installPacked = (tarball) => {
  for (let attempt = 1; attempt <= INSTALL_ATTEMPTS; attempt += 1) {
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
        join(work, tarball),
      ],
      { cwd: work, encoding: "utf8" }
    );
    process.stdout.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    if (result.status === 0) {
      return true;
    }

    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    if (!/ETARGET|notarget/u.test(output) || attempt === INSTALL_ATTEMPTS) {
      process.exitCode = result.status ?? 1;
      return false;
    }
    console.error(
      `A dependency is not on the registry yet; retrying the install in ${
        INSTALL_RETRY_DELAY_MS / 1000
      }s (${attempt}/${INSTALL_ATTEMPTS}).`
    );
    sleep(INSTALL_RETRY_DELAY_MS);
  }
  return false;
};

try {
  const tarball = execFileSync("npm", ["pack", "--silent", "--pack-destination", work], {
    cwd: packageDir,
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .at(-1);
  writeFileSync(
    join(work, "package.json"),
    JSON.stringify({ name: "verify-packed", private: true })
  );

  if (installPacked(tarball)) {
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
