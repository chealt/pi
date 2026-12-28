import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const packagesDir = join(root, "packages");
const releasePackages = readdirSync(packagesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => existsSync(join(packagesDir, name, ".releaserc.mjs")));

describe("release commit message", () => {
  test("names the released package and version", async () => {
    expect(releasePackages.length).toBeGreaterThan(0);
    for (const dir of releasePackages) {
      const pkg = JSON.parse(readFileSync(join(packagesDir, dir, "package.json"), "utf8"));
      const { default: config } = await import(
        pathToFileURL(join(packagesDir, dir, ".releaserc.mjs")).href
      );
      const git = config.plugins.find(
        (plugin) => Array.isArray(plugin) && plugin[0] === "@semantic-release/git"
      );
      expect(git?.[1]?.message).toBe(
        `chore(release): ${pkg.name}@\${nextRelease.version} [skip ci]\n\n\${nextRelease.notes}`
      );
    }
  });
});
