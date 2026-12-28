import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// semantic-release-monorepo imports each plugin from its own location in
// node_modules, so a local plugin needs an absolute path, not one relative to
// this package.
const dependencyUpdates = fileURLToPath(
  new URL("../../scripts/release-dependency-updates.mjs", import.meta.url)
);
const { name } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

export default {
  extends: "semantic-release-monorepo",
  branches: ["main"],
  tagFormat: "harness-server-v${version}",
  plugins: [
    [
      "@semantic-release/commit-analyzer",
      {
        releaseRules: [
          {
            type: "build",
            release: "patch",
          },
          {
            type: "chore",
            release: "patch",
          },
          {
            type: "ci",
            release: "patch",
          },
          {
            type: "docs",
            release: "patch",
          },
          {
            type: "refactor",
            release: "patch",
          },
          {
            type: "style",
            release: "patch",
          },
          {
            type: "test",
            release: "patch",
          },
        ],
      },
    ],
    "@semantic-release/release-notes-generator",
    dependencyUpdates,
    [
      "@semantic-release/changelog",
      {
        changelogFile: "CHANGELOG.md",
      },
    ],
    [
      "@semantic-release/exec",
      {
        verifyReleaseCmd: "node ../../scripts/verify-release.mjs .",
        publishCmd: "node ../../scripts/rewrite-workspace-deps.mjs .",
      },
    ],
    "@semantic-release/npm",
    "@semantic-release/github",
    [
      "@semantic-release/git",
      {
        assets: ["CHANGELOG.md", "package.json"],
        message: `chore(release): ${name}@\${nextRelease.version} [skip ci]\n\n\${nextRelease.notes}`,
      },
    ],
  ],
};
