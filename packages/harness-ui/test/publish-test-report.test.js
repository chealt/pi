import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publish } from "../scripts/publish-test-report.js";

const env = {
  REPORT_ID: "42-1",
  COMMIT_SHA: "abc123",
  SITE_URL: "https://ui.test/",
};

let dir;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "playwright-report-"));
  await mkdir(join(dir, "data"));
  await writeFile(join(dir, "index.html"), "<h1>Report</h1>");
  await writeFile(join(dir, "data", "shot.png"), "png");
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const fakes = () => {
  const writes = [];
  const calls = [];
  return {
    writes,
    calls,
    bucket: { write: async (key, data) => writes.push({ key, data }) },
    github: async (path, init = {}) => {
      calls.push({ path, method: init.method, body: JSON.parse(init.body) });
      return {};
    },
    readFile: (path) => `file:${path}`,
  };
};

describe("publish", () => {
  test("uploads the report under reports/{REPORT_ID}/ and links to it", async () => {
    const { writes, calls, ...deps } = fakes();
    const url = await publish({ dir, env, ...deps });
    expect(url).toBe("https://ui.test/reports/42-1/");
    expect(writes.map(({ key }) => key).toSorted()).toEqual([
      "reports/42-1/data/shot.png",
      "reports/42-1/index.html",
    ]);
    expect(writes.find(({ key }) => key.endsWith("index.html")).data).toBe(
      `file:${join(dir, "index.html")}`
    );
    expect(calls).toEqual([
      {
        path: "/statuses/abc123",
        method: "POST",
        body: expect.objectContaining({
          context: "Playwright report",
          state: "success",
          target_url: url,
        }),
      },
    ]);
  });

  test("refuses a report ID that isn't {run}-{attempt}", async () => {
    await expect(publish({ dir, env: { ...env, REPORT_ID: "../x" }, ...fakes() })).rejects.toThrow(
      "Not a report ID"
    );
  });

  test("refuses a folder without the HTML report", async () => {
    await expect(publish({ dir: join(dir, "data"), env, ...fakes() })).rejects.toThrow(
      "has no index.html"
    );
  });
});
