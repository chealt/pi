import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bitbucketPipeline, githubWorkflow } from "@chealt/harness-sync/protocol";
import {
  createRunnerClient,
  createRunnerExtension,
  formatRunners,
  runRunnerCommand,
} from "../src/runner.js";

/** A fake `/v1/runners` API that records what it is sent. */
const runnersApi = () => {
  const calls = [];
  const runners = [];
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    calls.push({ method: init.method, path, body, auth: init.headers.authorization });
    if (init.method === "POST") {
      const { secret: _secret, ...runner } = body;
      const added = { id: `r${runners.length + 1}`, ...runner, available: true };
      runners.push(added);
      return Response.json(
        {
          ...added,
          token: "chs_runner",
          tokenSecret: body.kind === "cloudflare" ? "HARNESS_RUNNER_TOKEN" : "CHEALT_SYNC_TOKEN",
        },
        { status: 201 }
      );
    }
    if (init.method === "DELETE") {
      return path.endsWith("/missing")
        ? Response.json({ error: "No such runner" }, { status: 404 })
        : Response.json({ deleted: true });
    }
    return Response.json(runners);
  };
  return { calls, client: createRunnerClient({ url: "https://cloud.test/", token: "dev", fetch }) };
};

const tempDir = () => mkdtempSync(join(tmpdir(), "runner-"));

describe("runner add", () => {
  test("registers a Cloudflare runner Worker by URL and token, with no template", async () => {
    const api = runnersApi();
    const cwd = tempDir();
    const asked = [];
    const text = await runRunnerCommand({
      args: ["add", "cloudflare"],
      options: { url: "https://runner.example.workers.dev" },
      client: api.client,
      ask: async (question, { secret }) => {
        asked.push({ question, secret });
        return secret ? "worker-token" : "";
      },
      confirm: async () => {
        throw new Error("no template to write");
      },
      cwd,
    });
    expect(api.calls[0].body).toEqual({
      kind: "cloudflare",
      label: "runner.example.workers.dev",
      config: { url: "https://runner.example.workers.dev" },
      secret: "worker-token",
    });
    expect(asked.map((item) => item.secret)).toEqual([true, false]);
    expect(text).toContain("wrangler secret put HARNESS_RUNNER_TOKEN");
    expect(text).not.toContain("CHEALT_SYNC_TOKEN");
    expect(text).toContain("chs_runner");
    await expect(
      runRunnerCommand({ args: ["template", "cloudflare"], client: api.client, cwd })
    ).rejects.toThrow("Usage: runner template github|bitbucket");
  });

  test("adds a GitHub runner from options and writes the workflow", async () => {
    const api = runnersApi();
    const cwd = tempDir();
    const text = await runRunnerCommand({
      args: ["add", "github"],
      options: { repository: "chealt/app", secret: "github_pat", write: true, label: "App" },
      client: api.client,
      ask: async () => "",
      cwd,
    });
    expect(api.calls[0]).toEqual({
      method: "POST",
      path: "/v1/runners",
      auth: "Bearer dev",
      body: {
        kind: "github",
        label: "App",
        config: { repository: "chealt/app", workflow: "chealt-continue.yml" },
        secret: "github_pat",
      },
    });
    expect(text).toContain("Store this token as CHEALT_SYNC_TOKEN");
    expect(text).toContain("chs_runner");
    expect(text).toContain("gh secret set CHEALT_SYNC_TOKEN --repo chealt/app");
    expect(readFileSync(join(cwd, ".github/workflows/chealt-continue.yml"), "utf8")).toBe(
      githubWorkflow()
    );
  });

  test("writes the workflow under the configured workflow filename", async () => {
    const api = runnersApi();
    const cwd = tempDir();
    await runRunnerCommand({
      args: ["add", "github"],
      options: { repository: "chealt/app", workflow: "ci.yml", secret: "github_pat", write: true },
      client: api.client,
      ask: async () => "",
      cwd,
    });
    expect(api.calls[0].body.config.workflow).toBe("ci.yml");
    expect(readFileSync(join(cwd, ".github/workflows/ci.yml"), "utf8")).toBe(githubWorkflow());
  });

  test("asks for what is missing for a Bitbucket runner, and keeps an existing pipeline file", async () => {
    const api = runnersApi();
    const cwd = tempDir();
    writeFileSync(join(cwd, "bitbucket-pipelines.yml"), "pipelines: {}\n");
    const answers = {
      "Bitbucket workspace:": "chealt",
      "Bitbucket repository:": "app",
      "Repository access token with Repository: Read and Pipelines: Write:": "bb_token",
    };
    const asked = [];
    const text = await runRunnerCommand({
      args: ["add", "bitbucket"],
      client: api.client,
      ask: async (question, { secret }) => {
        asked.push([question, secret]);
        return answers[question] ?? "";
      },
      confirm: async () => true,
      cwd,
    });
    expect(asked.find(([question]) => question.startsWith("Repository access"))[1]).toBe(true);
    expect(api.calls[0].body).toEqual({
      kind: "bitbucket",
      label: "chealt/app",
      config: { workspace: "chealt", repository: "app", pipeline: "chealt-continue" },
      secret: "bb_token",
    });
    expect(readFileSync(join(cwd, "bitbucket-pipelines.yml"), "utf8")).toBe("pipelines: {}\n");
    expect(text).toContain("bitbucket-pipelines.yml exists");
  });

  test("refuses a missing token and an unknown kind", async () => {
    const api = runnersApi();
    const run = (args) =>
      runRunnerCommand({
        args,
        options: { repository: "chealt/app" },
        client: api.client,
        ask: async () => "",
        cwd: tempDir(),
      });
    await expect(run(["add", "github"])).rejects.toThrow("is required");
    await expect(run(["add", "gitlab"])).rejects.toThrow("Runner kind must be one of");
    expect(api.calls).toEqual([]);
  });
});

describe("runner list, remove and template", () => {
  test("lists runners with their target and availability", () => {
    expect(formatRunners([])).toContain("No runners");
    expect(
      formatRunners([
        {
          id: "r1",
          kind: "github",
          label: "App",
          config: { repository: "chealt/app", workflow: "w.yml", ref: "dev" },
          available: false,
          reason: "The runner's API token was revoked",
        },
      ])
    ).toBe(
      "r1  github     App  chealt/app w.yml@dev  (unavailable: The runner's API token was revoked)"
    );
  });

  test("removes a runner, reporting the cloud's error", async () => {
    const api = runnersApi();
    const run = (args) => runRunnerCommand({ args, client: api.client, cwd: tempDir() });
    expect(await run(["remove", "r1"])).toContain("Removed runner r1");
    await expect(run(["remove", "missing"])).rejects.toThrow("No such runner");
    expect(await run(["template", "bitbucket"])).toBe(bitbucketPipeline());
  });

  test("templates run continue with the job id", () => {
    expect(githubWorkflow()).toContain("workflow_dispatch:");
    expect(githubWorkflow()).toContain("uses: chealt/pi/actions/continue@main");
    expect(githubWorkflow()).toContain("job-id: ${{ inputs.job_id }}");
    expect(githubWorkflow()).toContain("sync-token: ${{ secrets.CHEALT_SYNC_TOKEN }}");
    expect(bitbucketPipeline("ci-continue")).toContain("    ci-continue:\n");
    expect(bitbucketPipeline()).toContain('continue --job "$CHEALT_JOB_ID"');
  });

  test("prints a template without a client", async () => {
    const run = (args, options) => runRunnerCommand({ args, options, cwd: tempDir() });
    expect(await run(["template", "github"])).toBe(githubWorkflow());
    expect(await run(["template", "bitbucket"], { pipeline: "ci" })).toBe(bitbucketPipeline("ci"));
    await expect(run(["template", "github"], { workflow: "../evil.yml" })).rejects.toThrow(
      "is not a workflow filename"
    );
  });
});

describe("/runner", () => {
  const register = (getClient) => {
    let command;
    createRunnerExtension({ getClient })({
      registerCommand: (name, options) => {
        command = { name, ...options };
      },
    });
    return command;
  };
  const fakeUi = (answers = {}) => {
    const notes = [];
    return {
      notes,
      ui: {
        notify: (text, level) => notes.push([level, text]),
        select: async () => answers.kind,
        input: async (question) => answers[question] ?? "",
        confirm: async () => false,
      },
    };
  };

  test("needs a signed-in machine", async () => {
    const command = register(() => undefined);
    const { ui, notes } = fakeUi();
    await command.handler("list", { ui, cwd: tempDir() });
    expect(notes).toEqual([["error", "Sign in first: /sync login"]]);
  });

  test("prints a template while signed out", async () => {
    const command = register(() => undefined);
    const { ui, notes } = fakeUi();
    await command.handler("template github", { ui, cwd: tempDir() });
    expect(notes).toEqual([["info", githubWorkflow()]]);
  });

  test("adds a Cloudflare runner through dialogs", async () => {
    const api = runnersApi();
    const command = register(() => api.client);
    const { ui, notes } = fakeUi({
      "Runner Worker URL (https://…):": "https://runner.example.workers.dev",
      "The Worker's HARNESS_TOKEN:": "worker-token",
    });
    await command.handler("add cloudflare", { ui, cwd: tempDir() });
    expect(notes).toEqual([
      ["info", expect.stringContaining("wrangler secret put HARNESS_RUNNER_TOKEN")],
    ]);
    expect(api.calls[0].body).toEqual({
      kind: "cloudflare",
      label: "runner.example.workers.dev",
      config: { url: "https://runner.example.workers.dev" },
      secret: "worker-token",
    });
  });

  test("adds a runner through dialogs and lists it", async () => {
    const api = runnersApi();
    const command = register(() => api.client);
    expect(command.getArgumentCompletions("add").map((item) => item.value)).toEqual([
      "add github",
      "add bitbucket",
      "add cloudflare",
    ]);
    const { ui, notes } = fakeUi({
      kind: "github",
      "GitHub repository (owner/name):": "chealt/app",
      "Fine-grained token with Actions: Read and write on the repository:": "pat",
    });
    await command.handler("add", { ui, cwd: tempDir() });
    expect(notes[0][0]).toBe("info");
    expect(notes[0][1]).toContain("Added runner r1");
    await command.handler("", { ui, cwd: tempDir() });
    expect(notes[1]).toEqual(["info", "r1  github     chealt/app  chealt/app chealt-continue.yml"]);
  });
});
