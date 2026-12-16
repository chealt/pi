// Publishes CI's Playwright report (after chealt/ev-maps'
// packages/app/scripts/publish-test-report.js): uploads the HTML report to
// R2 under reports/{REPORT_ID}/, where the harness-ui Worker serves it to
// signed-in users at {SITE_URL}/reports/{REPORT_ID}/
// (src/pages/reports/[...path].js), and links to it in the "Playwright
// report" commit status. The bucket's expire-reports rule deletes it after
// 14 days, as long as GitHub keeps the artifact.
//
//   bun scripts/publish-test-report.js
//
// From the environment: visual-baseline.js's R2 settings, GITHUB_TOKEN,
// GITHUB_REPOSITORY, REPORT_ID (the run and its attempt), COMMIT_SHA, and
// SITE_URL (the Worker's origin). It reads playwright-report/, and writes
// report-url to $GITHUB_OUTPUT for visual-review.js.

import { appendFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { file as bunFile } from "bun";
import { baselineBucket } from "./visual-baseline.js";
import { githubApi } from "./visual-review.js";

const REPORT_DIR = "playwright-report";
const STATUS_CONTEXT = "Playwright report";
const REPORT_ID = /^\d+-\d+$/;
// Each upload mostly waits on R2, so several at a time.
const CONCURRENCY = 16;

const required = (env, name) => {
  const value = env[name];
  if (!value) {
    throw new Error(`${name} isn't set`);
  }
  return value;
};

// The folder's files, relative to it with "/" separators.
const filesIn = async (dir) =>
  (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split("\\").join("/"));

// Uploads `dir` under reports/{REPORT_ID}/ and sets the commit status.
// `bucket` has write(key, data) (or is a function returning one); `github`
// is visual-review.js's githubApi. Returns the report's URL.
const publish = async ({
  dir = REPORT_DIR,
  env = process.env,
  bucket = baselineBucket,
  github = githubApi(env),
  readFile = bunFile,
}) => {
  const id = required(env, "REPORT_ID");
  if (!REPORT_ID.test(id)) {
    throw new Error(`Not a report ID: ${id}`);
  }
  const files = await filesIn(dir);
  if (!files.includes("index.html")) {
    throw new Error(`${dir} has no index.html`);
  }
  const store = typeof bucket === "function" ? bucket() : bucket;
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const file = files[next++];
      // Bun.file gives each its content type, e.g. text/html.
      await store.write(`reports/${id}/${file}`, readFile(join(dir, file)));
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const url = `${required(env, "SITE_URL").replace(/\/+$/, "")}/reports/${id}/`;
  await github(`/statuses/${required(env, "COMMIT_SHA")}`, {
    method: "POST",
    body: JSON.stringify({
      context: STATUS_CONTEXT,
      state: "success",
      target_url: url,
      description: `${files.length} files; sign in to view`,
    }),
  });
  return url;
};

if (import.meta.main) {
  const url = await publish({});
  console.log(`Published the Playwright report: ${url}`);
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `report-url=${url}\n`);
  }
}

export { publish };
