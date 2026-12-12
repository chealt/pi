import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INTERRUPTED_TOOL_RESULT } from "@chealt/harness-core/repair";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

// The harness in workerd: the test Worker bundled by wrangler the way a
// deploy bundles it, with a real SQLite-backed Durable Object per session.
// Restarting Miniflare on the same storage evicts the objects mid-run.
let dir;
let script;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "harness-store-do-"));
  const config = JSON.parse(
    readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,(\s*[}\]])/g, "$1")
  );
  writeFileSync(
    join(dir, "wrangler.json"),
    JSON.stringify({
      name: "harness-test",
      main: new URL("fixtures/worker.js", import.meta.url).pathname,
      compatibility_date: config.compatibility_date,
      compatibility_flags: config.compatibility_flags,
      define: config.define,
    })
  );
  const build = Bun.spawn(
    [
      "bunx",
      "wrangler",
      "deploy",
      "--dry-run",
      "--outdir",
      join(dir, "dist"),
      "-c",
      join(dir, "wrangler.json"),
    ],
    {
      cwd: new URL("..", import.meta.url).pathname,
      env: { ...process.env, WRANGLER_HIDE_BANNER: "true", WRANGLER_SEND_METRICS: "false" },
      stdout: "pipe",
      stderr: "pipe",
    }
  );
  if ((await build.exited) !== 0) {
    throw new Error(`bundling the worker failed:\n${await new Response(build.stderr).text()}`);
  }
  script = readFileSync(join(dir, "dist", "worker.js"), "utf8");
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const start = async (responses) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script,
      compatibilityDate: "2026-05-01",
      compatibilityFlags: ["nodejs_compat"],
      durableObjects: { HARNESS: { className: "TestHarness", useSQLite: true } },
      resourcePersistencePath: join(dir, "storage"),
      bindings: { HARNESS_TOKEN: "secret", FAUX_RESPONSES: JSON.stringify(responses) },
    })
  );
  const url = String(await mf.ready).replace(/\/$/, "");
  const call = async (method, path, body) => {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  return { mf, url, call };
};

const waitFor = async (check, timeoutMs = 20_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error("timed out");
    }
    await Bun.sleep(100);
  }
};

const messages = (entries) =>
  entries.filter((entry) => entry.type === "message").map((entry) => entry.message);

const lastText = (entries) =>
  messages(entries)
    .findLast((message) => message.role === "assistant")
    ?.content.find((part) => part.type === "text")?.text;

describe("workerd", () => {
  test("runs a session, survives an eviction mid-tool-call and resumes it", async () => {
    const first = await start(["hello", { tool: "wait" }]);
    let id;
    try {
      expect((await fetch(`${first.url}/sessions`, { method: "POST" })).status).toBe(401);

      const created = await first.call("POST", "/sessions", {});
      expect(created.status).toBe(201);
      id = created.body.id;
      expect(created.body.config.tools).toEqual({ allow: ["wait"] });

      expect((await first.call("POST", `/sessions/${id}/prompt`, { text: "hi" })).status).toBe(202);
      await waitFor(async () => {
        const session = (await first.call("GET", `/sessions/${id}`)).body;
        return !session.running && lastText(session.entries) === "hello";
      });

      expect((await first.call("POST", `/sessions/${id}/prompt`, { text: "wait" })).status).toBe(
        202
      );
      await waitFor(async () =>
        messages((await first.call("GET", `/sessions/${id}`)).body.entries).some((message) =>
          message.content?.some?.((part) => part.type === "toolCall" && part.name === "wait")
        )
      );
    } finally {
      await first.mf.dispose();
    }

    // The object is gone mid-call. A new instance repairs and resumes it.
    const second = await start(["done"]);
    try {
      const session = await waitFor(async () => {
        const current = (await second.call("GET", `/sessions/${id}`)).body;
        return !current.running && lastText(current.entries) === "done" ? current : undefined;
      });
      const repaired = messages(session.entries).find((message) => message.role === "toolResult");
      expect(repaired).toMatchObject({ toolName: "wait", isError: true });
      expect(repaired.content[0].text).toBe(INTERRUPTED_TOOL_RESULT);
      expect(session.needsResume).toBe(false);
    } finally {
      await second.mf.dispose();
    }
  }, 90_000);
});
