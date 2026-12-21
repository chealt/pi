// Where CI's reports and the visual baselines go (after chealt/ev-maps'
// packages/app/scripts/report-storage.js): the R2 bucket the harness-ui
// Worker serves at {SITE_URL}/reports/ (its REPORTS binding,
// src/pages/reports/[...path].js), and the GitHub API for the commit
// statuses and comments linking to them. Shared by publish-test-report.js,
// visual-review.js and visual-baseline.js.
//
// From the environment: CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID and
// R2_SECRET_ACCESS_KEY (an R2 API token with Object Read & Write on the
// bucket, for its S3 API); GITHUB_TOKEN and GITHUB_REPOSITORY.

import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { S3Client, file as bunFile } from "bun";

const BUCKET = "chealt-harness-ui-visual-baseline";
// Each upload mostly waits on R2, so several at a time.
const CONCURRENCY = 16;

// A required setting from `env` (process.env by default).
const required = (env, name) => {
  const value = env[name];
  if (!value) {
    throw new Error(`${name} isn't set`);
  }
  return value;
};

// Through R2's S3 API: a bucket-scoped R2 token can't use Cloudflare's REST
// API.
const reportBucket = (env = process.env) =>
  new S3Client({
    accessKeyId: required(env, "R2_ACCESS_KEY_ID"),
    secretAccessKey: required(env, "R2_SECRET_ACCESS_KEY"),
    bucket: BUCKET,
    endpoint: `https://${required(env, "CLOUDFLARE_ACCOUNT_ID")}.r2.cloudflarestorage.com`,
  });

// The folder's files, relative to it with "/" separators.
const filesIn = async (dir) =>
  (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split("\\").join("/"));

// Every file of `dir` under `prefix` (a key ending in "/"), CONCURRENCY at a
// time. `bucket` has write(key, data); readFile(path) opens a file (Bun.file
// gives each its content type, e.g. text/html). Returns the count.
const uploadFolder = async (dir, prefix, { bucket = reportBucket(), readFile = bunFile } = {}) => {
  const files = await filesIn(dir);
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const file = files[next++];
      await bucket.write(`${prefix}${file}`, readFile(join(dir, file)));
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return files.length;
};

// The GitHub API wrapper for the repository: github(path, init) -> JSON.
const githubApi =
  (env = process.env) =>
  async (path, init = {}) => {
    const response = await fetch(
      `https://api.github.com/repos/${required(env, "GITHUB_REPOSITORY")}${path}`,
      {
        ...init,
        headers: {
          authorization: `Bearer ${required(env, "GITHUB_TOKEN")}`,
          accept: "application/vnd.github+json",
          "content-type": "application/json",
        },
      }
    );
    if (!response.ok) {
      throw new Error(`GitHub ${path}: ${response.status} ${await response.text()}`);
    }
    return response.json();
  };

// A commit status: { context, state, description, url }.
const postCommitStatus = (github, sha, { context, state, description, url }) =>
  github(`/statuses/${sha}`, {
    method: "POST",
    body: JSON.stringify({ context, state, description, target_url: url }),
  });

export {
  BUCKET,
  CONCURRENCY,
  filesIn,
  githubApi,
  postCommitStatus,
  reportBucket,
  required,
  uploadFolder,
};
