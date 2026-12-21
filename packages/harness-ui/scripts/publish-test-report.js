// Publishes CI's Playwright report (after chealt/ev-maps'
// packages/app/scripts/publish-test-report.js): uploads the HTML report to
// R2 under reports/{REPORT_ID}/ (report-storage.js), where the harness-ui
// Worker serves it to signed-in users at {SITE_URL}/reports/{REPORT_ID}/
// (src/pages/reports/[...path].js), and links to it in the "Playwright
// report" commit status. The bucket's expire-reports rule deletes it after
// 14 days, as long as GitHub keeps the artifact.
//
//   bun scripts/publish-test-report.js
//
// From the environment: report-storage.js's R2 and GitHub settings,
// REPORT_ID (the run and its attempt), COMMIT_SHA, and SITE_URL (the
// Worker's origin). It reads playwright-report/, and writes report-url to
// $GITHUB_OUTPUT.

import { appendFile } from "node:fs/promises";
import { file as bunFile } from "bun";
import {
  filesIn,
  githubApi,
  postCommitStatus,
  reportBucket,
  required,
  uploadFolder,
} from "./report-storage.js";

const REPORT_DIR = "playwright-report";
const STATUS_CONTEXT = "Playwright report";
const REPORT_ID = /^\d+-\d+$/;

// The report's ID, checked: it becomes a key prefix and a URL path.
const reportId = (env) => {
  const id = required(env, "REPORT_ID");
  if (!REPORT_ID.test(id)) {
    throw new Error(`Not a report ID: ${id}`);
  }
  return id;
};

// The report's URL on the Worker.
const reportUrl = (env) =>
  `${required(env, "SITE_URL").replace(/\/+$/, "")}/reports/${reportId(env)}/`;

// Uploads `dir` under reports/{REPORT_ID}/ and sets the commit status.
// `bucket` has write(key, data) (or is a function returning one); `github`
// is report-storage.js's githubApi. Returns the report's URL.
const publish = async ({
  dir = REPORT_DIR,
  env = process.env,
  bucket = reportBucket,
  github = githubApi(env),
  readFile = bunFile,
}) => {
  const id = reportId(env);
  if (!(await filesIn(dir)).includes("index.html")) {
    throw new Error(`${dir} has no index.html`);
  }
  const store = typeof bucket === "function" ? bucket(env) : bucket;
  const count = await uploadFolder(dir, `reports/${id}/`, { bucket: store, readFile });
  const url = reportUrl(env);
  await postCommitStatus(github, required(env, "COMMIT_SHA"), {
    context: STATUS_CONTEXT,
    state: "success",
    description: `${count} files; sign in to view`,
    url,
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

export { REPORT_DIR, publish, reportId, reportUrl };
