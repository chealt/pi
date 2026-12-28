// The baselines of the @ui tests' visual comparison (#227, #229): the
// screenshots captureUi matches with Playwright's toHaveScreenshot, taken on
// each main commit with `--update-snapshots=all` into visual-baseline/, and
// kept with CI's reports in R2 under reports/ui-baseline/{sha}/
// (report-storage.js; after chealt/ev-maps' packages/app/scripts/
// visual-baseline.js). The bucket's expire-reports rule deletes them after
// 14 days; a pull request on an older main commit then takes them itself.
//
//   bun scripts/visual-baseline.js upload {sha}
//     (on main, after the e2e tests: uploads visual-baseline/ under the
//     commit, then marks it complete)
//   bun scripts/visual-baseline.js download {sha}
//     (on a pull request, before the e2e tests: downloads main's {sha}
//     baselines into visual-baseline/, or those of its nearest first-parent
//     ancestor with the same harness-ui files; writes found=true or
//     found=false to $GITHUB_OUTPUT, and with found=false the job takes
//     them itself, #230)
//
// download needs the repository's history (git rev-list, git diff).
//
// From the environment: report-storage.js's R2 settings.

import { spawnSync } from "node:child_process";
import { appendFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { file as bunFile } from "bun";
import { CONCURRENCY, reportBucket } from "./report-storage.js";

const PREFIX = "reports/ui-baseline/";
const DIR = join(import.meta.dirname, "..", "visual-baseline");
const SHA = /^[0-9a-f]{40}$/;
const ROOT = join(import.meta.dirname, "..", "..", "..");
const WORKFLOW = join(ROOT, ".github", "workflows", "harness-ui.yml");
// How far back to look for an ancestor with the same harness-ui files.
const MAX_ANCESTORS = 30;

const commitPrefix = (sha) => {
  if (!SHA.test(sha ?? "")) {
    throw new Error(`Not a commit: ${sha}`);
  }
  return `${PREFIX}${sha}/`;
};

const screenshots = async () =>
  (await readdir(DIR, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".png"))
    .map((entry) => join(DIR, entry.name));

const keysUnder = async (bucket, prefix) => {
  const keys = [];
  let startAfter;
  for (;;) {
    const page = await bucket.list({ prefix, startAfter, maxKeys: 1000 });
    const found = (page.contents ?? []).map(({ key }) => key);
    keys.push(...found);
    if (!page.isTruncated || !found.length) {
      return keys;
    }
    startAfter = found.at(-1);
  }
};

const output = (line) =>
  process.env.GITHUB_OUTPUT ? appendFile(process.env.GITHUB_OUTPUT, `${line}\n`) : null;

// From the repository's root: git diff prints paths relative to it.
const gitIn =
  (cwd) =>
  (...args) =>
    spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// The paths of harness-ui.yml's `harness_ui` filter, as git pathspecs: a
// commit that changed none of them skipped the e2e tests and uploaded no
// baselines.
const harnessUiPathspecs = async () => {
  const workflow = Bun.YAML.parse(await bunFile(WORKFLOW).text());
  const filter = workflow.jobs.changes.steps.find(({ id }) => id === "filter");
  return Bun.YAML.parse(filter.with.filters).harness_ui.map((path) => `:(top,glob)${path}`);
};

// package.json at a commit, without its version.
const manifestAt = (git, commit, path) => {
  const { status, stdout } = git("show", `${commit}:${path}`);
  if (status !== 0) {
    return null;
  }
  const { version: _version, ...manifest } = JSON.parse(stdout);
  return JSON.stringify(manifest);
};

// Whether a file changed only as a release changes it: its changelog, or
// the version in package.json. Release commits are [skip ci], so they never
// upload baselines, and nothing they change shows in the UI.
const isReleaseChange = (git, from, to, path) => {
  const name = basename(path);
  if (name === "CHANGELOG.md") {
    return true;
  }
  if (name !== "package.json") {
    return false;
  }
  const before = manifestAt(git, from, path);
  return before !== null && before === manifestAt(git, to, path);
};

// Whether the files of `pathspecs` are the same at both commits, apart from
// releases.
const sameFiles = (git, from, to, pathspecs) => {
  const diff = git("diff", "--name-only", "--no-renames", "-z", from, to, "--", ...pathspecs);
  return (
    diff.status === 0 &&
    diff.stdout
      .split("\0")
      .filter(Boolean)
      .every((path) => isReleaseChange(git, from, to, path))
  );
};

// `sha`, then its first-parent ancestors while harness-ui's files are the
// same as at `sha`, apart from releases.
const sameUiCommits = (sha, pathspecs, git = gitIn(ROOT)) => {
  const log = git("rev-list", "--first-parent", `--max-count=${MAX_ANCESTORS}`, sha);
  const ancestors = log.status === 0 ? log.stdout.split("\n").filter(Boolean) : [sha];
  const commits = [];
  for (const ancestor of ancestors) {
    if (ancestor !== sha && !sameFiles(git, ancestor, sha, pathspecs)) {
      break;
    }
    commits.push(ancestor);
  }
  return commits.length ? commits : [sha];
};

// The commit's screenshots' keys, once its `complete` marker is there.
const completeKeys = async (bucket, sha) => {
  const prefix = commitPrefix(sha);
  const keys = await keysUnder(bucket, prefix);
  return keys.includes(`${prefix}complete`) ? keys.filter((key) => key.endsWith(".png")) : null;
};

const download = async (base) => {
  commitPrefix(base);
  const bucket = reportBucket();
  let sha;
  let keys;
  for (const candidate of sameUiCommits(base, await harnessUiPathspecs())) {
    keys = await completeKeys(bucket, candidate);
    if (keys) {
      sha = candidate;
      break;
    }
  }
  if (!keys) {
    console.log(`main's ${base} has no complete baselines yet.`);
    await output("found=false");
    return;
  }
  if (sha !== base) {
    console.log(`main's ${base} changed nothing in harness-ui since ${sha}: using its baselines.`);
  }
  await mkdir(DIR, { recursive: true });
  let next = 0;
  const worker = async () => {
    while (next < keys.length) {
      const key = keys[next++];
      await writeFile(
        join(DIR, basename(key)),
        new Uint8Array(await bucket.file(key).arrayBuffer())
      );
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`Downloaded main's ${sha} ${keys.length} baseline screenshots.`);
  await output("found=true");
};

// The screenshots, then a `complete` marker with their count, so a reader
// never takes a half-uploaded commit.
const upload = async (sha) => {
  const prefix = commitPrefix(sha);
  const files = await screenshots();
  if (!files.length) {
    throw new Error(`No screenshots in ${DIR}: did the @ui tests run?`);
  }
  const bucket = reportBucket();
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const file = files[next++];
      await bucket.write(`${prefix}${basename(file)}`, bunFile(file));
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  await bucket.write(`${prefix}complete`, String(files.length));
  console.log(`Uploaded ${files.length} baseline screenshots of ${sha}.`);
};

const commands = { download, upload };
if (import.meta.main) {
  const command = commands[process.argv[2]];
  if (!command) {
    console.error("Usage: bun scripts/visual-baseline.js download {sha} | upload {sha}");
    process.exit(1);
  }
  await command(...process.argv.slice(3));
}

export { gitIn, sameUiCommits };
