// The visual review of a pull request (#230), after chealt/ev-maps'
// packages/app/scripts/visual-review.js: after the e2e tests, from their
// JSON report (playwright-results.json). captureUi marks each @ui moment that
// differs from main's, or that main doesn't have, with a "visual-change"
// annotation, and Playwright attaches its expected, actual and diff images
// to the test. This
// - sets the "Visual review" commit status: green when nothing changed,
//   pending when something did, or green ("approved") when it did and a
//   maintainer added the visual-approved label (#231): VISUAL_APPROVED=1;
// - comments the changes on the pull request: main's screenshot and the
//   pull request's side by side, with the diff. The bucket isn't public, so
//   the images are uploaded to it under reviews/{REPORT_ID}/ and linked
//   with presigned URLs, which last 7 days (S3's longest). A later run
//   without changes updates the comment to say so.
//
//   bun scripts/visual-review.js
//
// From the environment: visual-baseline.js's R2 settings, GITHUB_TOKEN,
// GITHUB_REPOSITORY, REPORT_ID (the run and its attempt), COMMIT_SHA (the
// pull request's head), PULL_REQUEST, and REPORT_URL (the HTML report
// artifact, or the run).

import { appendFile, readFile } from "node:fs/promises";
import { file as bunFile } from "bun";
import { baselineBucket } from "./visual-baseline.js";

const RESULTS = "playwright-results.json";
const STATUS_CONTEXT = "Visual review";
const MARKER = "<!-- visual-review -->";
// S3's longest presigned URL.
const PRESIGN_SECONDS = 7 * 24 * 60 * 60;

const env = (name) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} isn't set`);
  }
  return value;
};

// [{ title, results }] from the JSON reporter's nested suites: the title
// without the file (the outermost suite).
const reportTests = (report) => {
  const tests = [];
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        tests.push({
          title: [...titles, spec.title].join(" › "),
          annotations: test.annotations ?? [],
          results: test.results ?? [],
        });
      }
    }
    for (const child of suite.suites ?? []) {
      walk(child, [...titles, child.title]);
    }
  };
  for (const file of report.suites ?? []) {
    walk(file, []);
  }
  return tests;
};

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
      changes.push({ test: test.title, change, screenshot, images });
    }
  }
  return changes;
};

// The commit status: success when nothing changed, pending when something
// did, success again once a maintainer approved the changes.
const reviewStatus = (changes, approved = false) => {
  if (!changes.length) {
    return { state: "success", description: "No visual changes" };
  }
  const count = (kind) => changes.filter(({ change }) => change === kind).length;
  const parts = [
    count("changed") && `${count("changed")} changed`,
    count("new") && `${count("new")} new`,
  ].filter(Boolean);
  if (approved) {
    return { state: "success", description: `${parts.join(", ")}: approved (visual-approved)` };
  }
  return { state: "pending", description: `${parts.join(", ")}: review the visual changes` };
};

// The uploaded image's name.
const imageName = (change, kind) =>
  `${change.screenshot.replace(/\.png$/, "").replace(/[^\w-]/g, "-")}-${kind}.png`;

// The comment: each change with main's screenshot and the pull request's
// side by side (the diff under them). `urls` maps a change's image kind to
// its URL: urls(change, kind).
const commentMarkdown = (changes, urls, reportUrl, approved = false) => {
  if (!changes.length) {
    return `${MARKER}\n## Visual review\n\nNo visual changes compared with \`main\` anymore.\n`;
  }
  const image = (change, kind, alt) =>
    change.images[kind] ? `<img src="${urls(change, kind)}" alt="${alt}" width="400">` : "";
  const sections = changes.map((change) => {
    if (change.change === "new") {
      return `### New: \`${change.screenshot}\`\n\n${change.test}\n\n${image(change, "actual", "This pull request")}\n`;
    }
    return [
      `### Changed: \`${change.screenshot}\``,
      "",
      change.test,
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
    `${reviewStatus(changes).description.split(":")[0]} compared with \`main\`. The [Playwright report](${reportUrl}) has the details; the images here expire after 7 days.`,
    "",
    approved
      ? "**Approved** with the `visual-approved` label: after the merge, these screenshots become `main`'s baselines.\n"
      : "Intended? A maintainer adds the `visual-approved` label to approve them.\n",
    ...sections,
  ].join("\n");
};

const github = async (path, init = {}) => {
  const response = await fetch(`https://api.github.com/repos/${env("GITHUB_REPOSITORY")}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${env("GITHUB_TOKEN")}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub ${path}: ${response.status} ${await response.text()}`);
  }
  return response.json();
};

// The pull request's visual review comment: written when there are changes,
// updated when there no longer are.
const comment = async (body, hasChanges) => {
  const pullRequest = env("PULL_REQUEST");
  const comments = await github(`/issues/${pullRequest}/comments?per_page=100`);
  const own = comments.find((each) => each.body.includes(MARKER));
  if (!own && !hasChanges) {
    return;
  }
  await github(own ? `/issues/comments/${own.id}` : `/issues/${pullRequest}/comments`, {
    method: own ? "PATCH" : "POST",
    body: JSON.stringify({ body }),
  });
};

if (import.meta.main) {
  const report = JSON.parse(await readFile(RESULTS, "utf8"));
  const changes = visualChanges(reportTests(report));
  const reportUrl = env("REPORT_URL");
  const approved = process.env.VISUAL_APPROVED === "1";
  const urls = new Map();
  if (changes.length) {
    const bucket = baselineBucket();
    const prefix = `reviews/${env("REPORT_ID")}/`;
    for (const change of changes) {
      for (const [kind, path] of Object.entries(change.images)) {
        const key = `${prefix}${imageName(change, kind)}`;
        await bucket.write(key, bunFile(path));
        urls.set(
          `${change.screenshot}:${kind}`,
          bucket.presign(key, { expiresIn: PRESIGN_SECONDS })
        );
      }
    }
  }
  await github(`/statuses/${env("COMMIT_SHA")}`, {
    method: "POST",
    body: JSON.stringify({
      context: STATUS_CONTEXT,
      target_url: reportUrl,
      ...reviewStatus(changes, approved),
    }),
  });
  await comment(
    commentMarkdown(
      changes,
      (change, kind) => urls.get(`${change.screenshot}:${kind}`),
      reportUrl,
      approved
    ),
    changes.length > 0
  );
  for (const { test, change, screenshot } of changes) {
    console.log(`${change}: ${screenshot} (${test})`);
  }
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `visual-changes=${changes.length}\n`);
  }
}

export { commentMarkdown, imageName, reportTests, reviewStatus, visualChanges };
