#!/usr/bin/env node
// semantic-release verifyReleaseCmd: check the package works as published
// before semantic-release commits the version bump and pushes the tag, so a
// version that cannot be published is never tagged.
//
// Rewrites `workspace:` dependency ranges (as the publish step will), runs
// verify-packed, then restores package.json so the rewritten ranges are not
// committed.
// Usage: verify-release.mjs [packageDir]
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scripts = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(process.argv[2] ?? ".");
const manifest = join(packageDir, "package.json");
const original = readFileSync(manifest, "utf8");

const run = (script) =>
  execFileSync(process.execPath, [join(scripts, script), packageDir], { stdio: "inherit" });

try {
  run("rewrite-workspace-deps.mjs");
  run("verify-packed.mjs");
} catch (error) {
  process.exitCode = error.status ?? 1;
} finally {
  writeFileSync(manifest, original);
}
