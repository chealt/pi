// The visual review of a pull request (#230), after chealt/ev-maps'
// packages/app/scripts/visual-review.js: in the Visual review workflow
// (visual-review.yml, #538), after PR review, from the HTML report artifact of
// the pull request's UI app run (html-report.js).
// captureUi marks each @ui moment that differs from main's, or that main
// doesn't have, with a "visual-change" annotation, and Playwright attaches
// its expected, actual and diff images to the test. This
// - sets the "Visual review" commit status: green when nothing changed,
//   pending when something did, targeting the run, until the AI visual
//   approval job approves clearly intentional changes (#548) or a reviewer of
//   the harness-ui-visual-review environment approves the workflow's Visual
//   approval job (#302), either of which turns it green;
// - comments the changes on the pull request: main's screenshot and the
//   pull request's side by side, with the diff, each linked to its test in
//   the report. The images are copied into the report's ui/ folder
//   (reports/{REPORT_ID}/ui/), which the Worker serves to everyone, so the
//   comment shows them as long as the report is kept. A later run without
//   changes updates the comment to say so.
//
//   bun scripts/visual-review.js
//
// From the environment: report-storage.js's R2 and GitHub settings,
// REPORT_ID (the UI app run and its attempt), COMMIT_SHA (the pull request's
// head), PULL_REQUEST, SITE_URL (the Worker's origin) and RUN_URL (the Visual
// review run, whose AI visual approval or Visual approval job approves the
// changes). It outputs
// visual-changes (their number) and visual-report-url for that job.

import { appendFile, realpath } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { file as bunFile } from "bun";
import { reportTests } from "./html-report.js";
import { REPORT_DIR, reportId, reportUrl } from "./publish-test-report.js";
import { githubApi, postCommitStatus, reportBucket, required } from "./report-storage.js";

const STATUS_CONTEXT = "Visual review";
const MARKER = "<!-- visual-review -->";

/** An attachment path inside the report (`dir`); rejects `..` and absolute paths. */
const reportFile = (dir, path) => {
  const root = resolve(dir);
  const file = resolve(root, path);
  if (file !== root && !file.startsWith(`${root}${sep}`)) {
    throw new Error(`The visual review's attachment ${path} is outside ${dir}`);
  }
  return join(dir, path);
};

const insideReport = async (dir, file) => {
  const [root, real] = await Promise.all([realpath(dir), realpath(file)]);
  if (real !== root && !real.startsWith(`${root}${sep}`)) {
    throw new Error(`The visual review's attachment ${file} is outside ${dir}`);
  }
  return real;
};

/** `path` in `dir` after resolving symlinks: it must stay inside `dir`. */
const resolvedReportFile = async (dir, path) => insideReport(dir, reportFile(dir, path));

/** Reads an attachment in `dir`, after resolving symlinks: it must stay inside `dir`. */
const readReportImage = async (dir, file) => bunFile(await insideReport(dir, file));

const annotationsOf = (test) => {
  // The last attempt's; older Playwright keeps them on the test.
  const last = test.results.at(-1);
  const annotations = last?.annotations?.length ? last.annotations : test.annotations;
  return annotations.filter(({ type }) => type === "visual-change");
};

// [{ test, change: "changed" | "new", screenshot, images }], images being
// the paths of Playwright's { expected, actual, diff } attachments for the
// screenshot ({ actual } for a new one). Playwright cuts a long screenshot
// name to 60 characters (with a hash) in its attachment names, so a
// changed one's are paired with its annotation in order, not by name; a
// new one's is named after the screenshot (captureUi attaches it).
const visualChanges = (tests) => {
  const changes = [];
  for (const test of tests) {
    const attachments = test.results.at(-1)?.attachments ?? [];
    const expected = attachments.filter(({ name }) => name.endsWith("-expected.png"));
    let compared = 0;
    for (const { description } of annotationsOf(test)) {
      const [change, screenshot] = description.split(": ");
      const base = screenshot.replace(/\.png$/, "");
      const images = {};
      if (change === "changed") {
        const attached = expected[compared++];
        if (attached?.path) {
          images.expected = attached.path;
        }
        // Its actual and diff share its (possibly trimmed) attachment name.
        const trimmed = attached?.name.replace(/-expected\.png$/, "");
        if (trimmed) {
          for (const kind of ["actual", "diff"]) {
            const path = attachments.find(({ name }) => name === `${trimmed}-${kind}.png`)?.path;
            if (path) {
              images[kind] = path;
            }
          }
        }
      } else {
        const path = attachments.find(({ name }) => name === `${base}-actual.png`)?.path;
        if (path) {
          images.actual = path;
        }
      }
      changes.push({ test: test.title, testId: test.testId, change, screenshot, images });
    }
  }
  return changes;
};

// The commit status: success when nothing changed, pending when something
// did (the AI visual approval or Visual approval job turns it green).
const reviewStatus = (changes) => {
  if (!changes.length) {
    return { state: "success", description: "No visual changes" };
  }
  const count = (kind) => changes.filter(({ change }) => change === kind).length;
  const parts = [
    count("changed") && `${count("changed")} changed`,
    count("new") && `${count("new")} new`,
  ].filter(Boolean);
  return {
    state: "pending",
    description: `${parts.join(", ")}: approve the visual changes (Visual approval job)`,
  };
};

// The published image's name (only [\w-] in the public ui/ folder).
const imageName = (change, kind) =>
  `visual--${change.screenshot.replace(/\.png$/, "").replace(/[^\w-]/g, "-")}-${kind}.png`;

// The comment: each change with main's screenshot and the pull request's
// side by side (the diff under them), each linked to its test in the
// report. `imagesUrl` is the report's ui/ folder's URL.
const commentMarkdown = (changes, imagesUrl, reportUrl, runUrl) => {
  if (!changes.length) {
    return `${MARKER}\n## Visual review\n\nNo visual changes compared with \`main\` anymore.\n`;
  }
  const testLink = (change) =>
    change.testId ? `[${change.test}](${reportUrl}#?testId=${change.testId})` : change.test;
  const image = (change, kind, alt) =>
    change.images[kind]
      ? `<img src="${imagesUrl}${imageName(change, kind)}" alt="${alt}" width="400">`
      : "";
  const sections = changes.map((change) => {
    if (change.change === "new") {
      return `### New: \`${change.screenshot}\`\n\n${testLink(change)}\n\n${image(change, "actual", "This pull request")}\n`;
    }
    return [
      `### Changed: \`${change.screenshot}\``,
      "",
      testLink(change),
      "",
      "| `main` | This pull request |",
      "| --- | --- |",
      `| ${image(change, "expected", "main")} | ${image(change, "actual", "This pull request")} |`,
      "",
      `<details><summary>Diff</summary>\n\n${image(change, "diff", "Diff")}\n\n</details>`,
      "",
    ].join("\n");
  });
  return [
    MARKER,
    "## Visual review",
    "",
    `**[Review and approve the visual changes →](${runUrl})**`,
    "",
    `${reviewStatus(changes).description.split(":")[0]} compared with \`main\`. If they're intended, approve them on the run: **Review deployments**, then **harness-ui-visual-review**. After the merge, they become \`main\`'s baselines. The [Playwright report](${reportUrl}) has the details (sign in to view).`,
    "",
    ...sections,
  ].join("\n");
};

// The pull request's visual review comment, if any: every page of comments.
const ownComment = async (github, pullRequest) => {
  for (let page = 1; ; page++) {
    const comments = await github(`/issues/${pullRequest}/comments?per_page=100&page=${page}`);
    const own = comments.find((each) => each.body?.includes(MARKER));
    if (own || comments.length < 100) {
      return own;
    }
  }
};

// The pull request's visual review comment: written when there are changes,
// updated when there no longer are.
const comment = async (github, pullRequest, body, hasChanges) => {
  const own = await ownComment(github, pullRequest);
  if (!own && !hasChanges) {
    return;
  }
  await github(own ? `/issues/comments/${own.id}` : `/issues/${pullRequest}/comments`, {
    method: own ? "PATCH" : "POST",
    body: JSON.stringify({ body }),
  });
};

// The review of the HTML report's tests (html-report.js's reportTests):
// publishes the changes' images in the report's ui/ folder, sets the commit
// status and writes or updates the comment. `bucket` has write(key, data),
// or is a function returning one (only called when there are changes);
// `github` is report-storage.js's githubApi; readImage(path) opens one of
// the report's files (bunFile), `dir` being the report. Returns the changes.
const review = async ({
  tests,
  dir = REPORT_DIR,
  env = process.env,
  bucket = reportBucket,
  github = githubApi(env),
  readImage,
}) => {
  const read = readImage ?? ((path) => readReportImage(dir, path));
  const changes = visualChanges(tests);
  const id = reportId(env);
  const url = reportUrl(env);
  const runUrl = required(env, "RUN_URL");
  if (changes.length) {
    const store = typeof bucket === "function" ? bucket(env) : bucket;
    for (const change of changes) {
      for (const [kind, path] of Object.entries(change.images)) {
        await store.write(
          `reports/${id}/ui/${imageName(change, kind)}`,
          await read(reportFile(dir, path))
        );
      }
    }
  }
  await postCommitStatus(github, required(env, "COMMIT_SHA"), {
    context: STATUS_CONTEXT,
    // Pending, it leads to the run, where the changes are approved.
    url: changes.length ? runUrl : url,
    ...reviewStatus(changes),
  });
  await comment(
    github,
    required(env, "PULL_REQUEST"),
    commentMarkdown(changes, `${url}ui/`, url, runUrl),
    changes.length > 0
  );
  return changes;
};

if (import.meta.main) {
  const changes = await review({ tests: await reportTests(REPORT_DIR) });
  for (const { test, change, screenshot } of changes) {
    console.log(`${change}: ${screenshot} (${test})`);
  }
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(
      process.env.GITHUB_OUTPUT,
      `visual-changes=${changes.length}\nvisual-report-url=${reportUrl(process.env)}\n`
    );
  }
}

export {
  commentMarkdown,
  imageName,
  reportFile,
  resolvedReportFile,
  review,
  reviewStatus,
  visualChanges,
};
