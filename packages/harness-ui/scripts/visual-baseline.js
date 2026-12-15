// The baselines of the @ui tests' visual comparison (#227, #229): the
// screenshots captureUi matches with Playwright's toHaveScreenshot, taken on
// each main commit with `--update-snapshots=all` into visual-baseline/, and
// kept in R2 (after chealt/ev-maps' packages/app/scripts/visual-baseline.js).
//
//   bun scripts/visual-baseline.js upload {sha}
//     (on main, after the e2e tests: uploads visual-baseline/ under
//     {sha}/, then marks it complete and points main/latest at it)
//   bun scripts/visual-baseline.js download {sha}
//     (on a pull request, before the e2e tests: downloads main's {sha}
//     baselines into visual-baseline/, or those of its nearest first-parent
//     ancestor with the same harness-ui files; writes found=true or
//     found=false to $GITHUB_OUTPUT, and with found=false the job takes
//     them itself, #230)
//
// download needs the repository's history (git rev-list, git diff).
//
// From the environment: CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID and
// R2_SECRET_ACCESS_KEY (an R2 API token with Object Read & Write on the
// bucket, for its S3 API).

import { spawnSync } from "node:child_process";
import { appendFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { S3Client, file as bunFile } from "bun";

const BUCKET = "chealt-harness-ui-visual-baseline";
const DIR = join(import.meta.dirname, "..", "visual-baseline");
const SHA = /^[0-9a-f]{40}$/;
const WORKFLOW = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  ".github",
  "workflows",
  "harness-ui.yml"
);
// How far back to look for an ancestor with the same harness-ui files.
const MAX_ANCESTORS = 30;
// Each upload mostly waits on R2, so several at a time.
const CONCURRENCY = 16;

const env = (name) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} isn't set`);
  }
  return value;
};

// Through R2's S3 API: a bucket-scoped R2 token can't use Cloudflare's REST
// API.
const baselineBucket = () =>
  new S3Client({
    accessKeyId: env("R2_ACCESS_KEY_ID"),
    secretAccessKey: env("R2_SECRET_ACCESS_KEY"),
    bucket: BUCKET,
    endpoint: `https://${env("CLOUDFLARE_ACCOUNT_ID")}.r2.cloudflarestorage.com`,
  });

const commitPrefix = (sha) => {
  if (!SHA.test(sha ?? "")) {
    throw new Error(`Not a commit: ${sha}`);
  }
  return `${sha}/`;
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

const git = (...args) => spawnSync("git", args, { encoding: "utf8" });

// The paths of harness-ui.yml's `harness_ui` filter, as git pathspecs: a
// commit that changed none of them skipped the e2e tests and uploaded no
// baselines.
const harnessUiPathspecs = async () => {
  const workflow = Bun.YAML.parse(await bunFile(WORKFLOW).text());
  const filter = workflow.jobs.changes.steps.find(({ id }) => id === "filter");
  return Bun.YAML.parse(filter.with.filters).harness_ui.map((path) => `:(top,glob)${path}`);
};

// `sha`, then its first-parent ancestors while harness-ui's files are the
// same as at `sha`.
const sameUiCommits = async (sha) => {
  const pathspecs = await harnessUiPathspecs();
  const log = git("rev-list", "--first-parent", `--max-count=${MAX_ANCESTORS}`, sha);
  const ancestors = log.status === 0 ? log.stdout.split("\n").filter(Boolean) : [sha];
  const commits = [];
  for (const ancestor of ancestors) {
    if (
      ancestor !== sha &&
      git("diff", "--quiet", ancestor, sha, "--", ...pathspecs).status !== 0
    ) {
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
  const bucket = baselineBucket();
  let sha;
  let keys;
  for (const candidate of await sameUiCommits(base)) {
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
// never takes a half-uploaded commit; then main/latest names the commit.
const upload = async (sha) => {
  const prefix = commitPrefix(sha);
  const files = await screenshots();
  if (!files.length) {
    throw new Error(`No screenshots in ${DIR}: did the @ui tests run?`);
  }
  const bucket = baselineBucket();
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const file = files[next++];
      await bucket.write(`${prefix}${basename(file)}`, bunFile(file));
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  await bucket.write(`${prefix}complete`, String(files.length));
  await bucket.write("main/latest", sha);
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

export { BUCKET, baselineBucket };
