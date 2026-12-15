// The baselines of the @ui tests' visual comparison (#227, #229): the
// screenshots captureUi matches with Playwright's toHaveScreenshot, taken on
// each main commit with `--update-snapshots=all` into visual-baseline/, and
// kept in R2 (after chealt/ev-maps' packages/app/scripts/visual-baseline.js).
//
//   bun scripts/visual-baseline.js upload {sha}
//     (on main, after the e2e tests: uploads visual-baseline/ under
//     {sha}/, then marks it complete and points main/latest at it)
//
// From the environment: CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID and
// R2_SECRET_ACCESS_KEY (an R2 API token with Object Read & Write on the
// bucket, for its S3 API).

import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { S3Client, file as bunFile } from "bun";

const BUCKET = "chealt-harness-ui-visual-baseline";
const DIR = join(import.meta.dirname, "..", "visual-baseline");
const SHA = /^[0-9a-f]{40}$/;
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

const commands = { upload };
const command = commands[process.argv[2]];
if (!command) {
  console.error("Usage: bun scripts/visual-baseline.js upload {sha}");
  process.exit(1);
}
await command(...process.argv.slice(3));
