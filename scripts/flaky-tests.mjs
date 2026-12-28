#!/usr/bin/env bun
/**
 * The flaky end-to-end tests of recent runs on main, the most frequent first,
 * as Markdown for the Flaky tests workflow
 * (.github/workflows/flaky-tests.yml). Prints nothing when there are none.
 *
 *   bun scripts/flaky-tests.mjs [runs]   (50 by default, 100 at most)
 *
 * Playwright's GitHub reporter leaves a "Playwright Run Summary" notice on
 * the job, which lists the tests that passed on a retry, and an annotation
 * with the error of each failed attempt. After chealt/ev-maps'
 * packages/app/scripts/flaky-tests.js.
 *
 * Reads GitHub through the `gh` CLI (GH_TOKEN, GH_REPO).
 */
import { execFileSync } from "node:child_process";

const JOB = "E2E harness-ui";
const SUMMARY_TITLE = "Playwright Run Summary";
const MAX_ERROR_LENGTH = 2000;

/** `[chromium] › a.spec.js:9:3 › shows it` without the project and header rule. */
const testOf = (line) =>
  line
    .trim()
    .replace(/^\[[^\]]+\] › /, "")
    .replace(/\s*─+\s*$/, "");

/** The tests under the "N flaky" line of a summary, up to the next count. */
export const flakyOfSummary = (message) => {
  const lines = message.split("\n");
  const start = lines.findIndex((line) => /^\s*\d+ flaky\s*$/.test(line));
  if (start === -1) {
    return [];
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) =>
    /^\s*\d+ (passed|failed|skipped|did not run|interrupted)/.test(line)
  );
  return (end === -1 ? rest : rest.slice(0, end)).map(testOf).filter(Boolean);
};

/** The flaky tests of `[{ url, annotations }]`, the most frequent first. */
export const flakyTests = (jobs) => {
  const byTest = new Map();
  for (const { url, annotations } of jobs) {
    const summaries = annotations.filter(({ title }) => title?.includes(SUMMARY_TITLE));
    for (const test of summaries.flatMap(({ message }) => flakyOfSummary(message ?? ""))) {
      const entry = byTest.get(test) ?? { test, runs: [] };
      entry.runs.push(url);
      entry.error ??= annotations
        .find((a) => a.annotation_level === "failure" && testOf(a.title ?? "") === test)
        ?.message?.slice(0, MAX_ERROR_LENGTH);
      byTest.set(test, entry);
    }
  }
  return [...byTest.values()].sort(
    (a, b) => b.runs.length - a.runs.length || a.test.localeCompare(b.test)
  );
};

const fence = (text) => {
  const ticks = "`".repeat(
    Math.max(4, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1))
  );
  return `${ticks}text\n${text}\n${ticks}`;
};

export const render = (tests) =>
  tests
    .map(({ test, runs, error }) =>
      [
        `### ${test}`,
        `Flaky in ${runs.length} run(s):\n\n${runs.map((url) => `- ${url}`).join("\n")}`,
        ...(error ? [fence(error)] : []),
      ].join("\n\n")
    )
    .join("\n\n");

const api = (path, retries = 2) => {
  try {
    return JSON.parse(
      execFileSync("gh", ["api", `repos/{owner}/{repo}/${path}`], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        timeout: 30_000,
      })
    );
  } catch (error) {
    // About a hundred requests a run: one network error must not stop it.
    if (retries === 0) {
      throw error;
    }
    return api(path, retries - 1);
  }
};

const main = () => {
  const count = Math.min(Number(process.argv[2]) || 50, 100);
  const { workflow_runs: runs } = api(
    `actions/workflows/harness-ui.yml/runs?branch=main&event=push&status=completed&per_page=${count}`
  );
  const jobs = runs.flatMap((run) =>
    api(`actions/runs/${run.id}/jobs?per_page=100`)
      .jobs.filter(({ name, conclusion }) => name === JOB && conclusion !== "skipped")
      .map(({ id }) => ({
        url: run.html_url,
        annotations: api(`check-runs/${id}/annotations?per_page=100`),
      }))
  );
  const tests = flakyTests(jobs);
  if (tests.length > 0) {
    console.log(render(tests));
  }
};

if (import.meta.main) {
  main();
}
