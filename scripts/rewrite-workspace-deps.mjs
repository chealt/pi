#!/usr/bin/env node
// `npm publish` does not rewrite `workspace:*` dependency ranges, so the
// published package.json would point at versions npm cannot resolve. Run in a
// package directory as its `prepublishOnly` script: it pins every
// `workspace:*` dependency to `^<version>` of the matching workspace package.
// npm re-reads the manifest after packing, so the pins must stay in place for
// the whole publish. semantic-release commits package.json before publishing,
// so they never reach git. `--restore` puts back the backup the rewrite keeps.
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const pkgPath = resolve("package.json");
const backupPath = `${pkgPath}.workspace-backup`;

if (process.argv.includes("--restore")) {
  if (existsSync(backupPath)) {
    renameSync(backupPath, pkgPath);
  }
  process.exit(0);
}

const packagesDir = resolve(import.meta.dirname, "..", "packages");
const versions = new Map();
for (const dir of readdirSync(packagesDir)) {
  const file = join(packagesDir, dir, "package.json");
  if (!existsSync(file)) {
    continue;
  }
  const { name, version } = JSON.parse(readFileSync(file, "utf8"));
  if (name && version) {
    versions.set(name, version);
  }
}

const source = readFileSync(pkgPath, "utf8");
const pkg = JSON.parse(source);
let changed = false;
for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
  for (const [name, range] of Object.entries(pkg[field] ?? {})) {
    if (!range.startsWith("workspace:")) {
      continue;
    }
    const version = versions.get(name);
    if (!version) {
      throw new Error(`No workspace package named ${name}`);
    }
    pkg[field][name] = `^${version}`;
    changed = true;
  }
}

if (changed) {
  writeFileSync(backupPath, source);
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
}
