import { describe, expect, test } from "bun:test";
import { createProviders } from "../src/providers.js";

/** A fake provider API: `routes` maps `METHOD url` to `[status, body]`. */
const mockApi = (routes) => {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({
      method,
      url,
      headers: init.headers,
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    });
    const [status, body] = routes[`${method} ${url}`] ?? [404, { message: "Not Found" }];
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  };
  return { calls, fetch };
};

const job = { id: "job123", sessionId: "s1", state: "queued" };

describe("GitHub Actions runner", () => {
  const config = { repository: "chealt/app", workflow: "chealt-continue.yml" };
  const workflow = "https://api.github.com/repos/chealt/app/actions/workflows/chealt-continue.yml";

  test("checks the token can see the workflow", async () => {
    const api = mockApi({ [`GET ${workflow}`]: [200, { id: 1, state: "active" }] });
    const { verifiers } = createProviders({ fetch: api.fetch });
    await verifiers.github({ config, secret: "github_pat_ok" });
    expect(api.calls[0].headers.authorization).toBe("Bearer github_pat_ok");

    const refused = mockApi({ [`GET ${workflow}`]: [401, { message: "Bad credentials" }] });
    await expect(
      createProviders({ fetch: refused.fetch }).verifiers.github({ config, secret: "old" })
    ).rejects.toThrow(
      "GitHub workflow chealt-continue.yml: the token is invalid or expired (Bad credentials)"
    );
  });

  test("tells when the token expires, and that a refused one no longer works", async () => {
    const answer = (status, headers) => async () => new Response("{}", { status, headers });
    const expiring = createProviders({
      fetch: answer(200, { "github-authentication-token-expiration": "2027-01-31 08:00:00 UTC" }),
    });
    expect(await expiring.verifiers.github({ config, secret: "t" })).toEqual({
      expiresAt: Date.parse("2027-01-31T08:00:00Z"),
    });
    const lasting = createProviders({ fetch: answer(200) });
    expect(await lasting.verifiers.github({ config, secret: "t" })).toBeUndefined();

    const dispatch = (status) =>
      createProviders({ fetch: answer(status) })
        .dispatchers.github({ job, runner: { config: { ...config, ref: "dev" } }, secret: "t" })
        .catch((error) => error.refused);
    expect(await dispatch(401)).toBe(true);
    expect(await dispatch(403)).toBe(false);
  });

  test("dispatches the workflow on the default branch with the job id", async () => {
    const api = mockApi({
      "GET https://api.github.com/repos/chealt/app": [200, { default_branch: "trunk" }],
      [`POST ${workflow}/dispatches`]: [204],
    });
    const { dispatchers } = createProviders({ fetch: api.fetch });
    await dispatchers.github({ job, runner: { config }, secret: "github_pat_ok" });
    expect(api.calls.at(-1)).toMatchObject({
      method: "POST",
      url: `${workflow}/dispatches`,
      body: { ref: "trunk", inputs: { job_id: "job123" } },
    });
  });

  test("dispatches on the runner's ref, and explains a refusal", async () => {
    const api = mockApi({ [`POST ${workflow}/dispatches`]: [204] });
    const { dispatchers } = createProviders({ fetch: api.fetch });
    await dispatchers.github({ job, runner: { config: { ...config, ref: "dev" } }, secret: "t" });
    expect(api.calls.map((call) => call.body?.ref)).toEqual(["dev"]);

    const refused = mockApi({ [`POST ${workflow}/dispatches`]: [403, { message: "nope" }] });
    await expect(
      createProviders({ fetch: refused.fetch }).dispatchers.github({
        job,
        runner: { config: { ...config, ref: "dev" } },
        secret: "t",
      })
    ).rejects.toThrow("GitHub dispatch of chealt-continue.yml: the token lacks the permission");
  });
});

describe("Bitbucket Pipelines runner", () => {
  const config = { workspace: "chealt", repository: "app", pipeline: "chealt-continue" };
  const repository = "https://api.bitbucket.org/2.0/repositories/chealt/app";

  test("checks the token can see the repository", async () => {
    const api = mockApi({ [`GET ${repository}`]: [200, { mainbranch: { name: "main" } }] });
    await createProviders({ fetch: api.fetch }).verifiers.bitbucket({ config, secret: "ok" });
    expect(api.calls[0].headers.authorization).toBe("Bearer ok");

    const missing = mockApi({});
    await expect(
      createProviders({ fetch: missing.fetch }).verifiers.bitbucket({ config, secret: "ok" })
    ).rejects.toThrow("Bitbucket repository chealt/app: not found, or the token can't see it");
  });

  test("runs the custom pipeline on the main branch with the job id", async () => {
    const api = mockApi({
      [`GET ${repository}`]: [200, { mainbranch: { name: "main" } }],
      [`POST ${repository}/pipelines/`]: [201, { uuid: "{p}" }],
    });
    await createProviders({ fetch: api.fetch }).dispatchers.bitbucket({
      job,
      runner: { config },
      secret: "ok",
    });
    expect(api.calls.at(-1)).toMatchObject({
      method: "POST",
      url: `${repository}/pipelines/`,
      body: {
        target: {
          type: "pipeline_ref_target",
          ref_type: "branch",
          ref_name: "main",
          selector: { type: "custom", pattern: "chealt-continue" },
        },
        variables: [{ key: "CHEALT_JOB_ID", value: "job123" }],
      },
    });
  });
});

describe("Cloudflare runner Worker", () => {
  test("its health check says why it can't take a job", async () => {
    const health = (fetch) =>
      createProviders({ fetch }).healthChecks.cloudflare({
        config: { url: "https://runner.example.dev" },
        secret: "t",
      });
    const answer = (status, body) => async () => Response.json(body, { status });
    expect(await health(answer(200, { runner: "chealt-harness", ready: true }))).toBeUndefined();
    expect(await health(answer(200, { runner: "chealt-harness", ready: false }))).toContain(
      "HARNESS_RUNNER_TOKEN"
    );
    expect(await health(answer(401, {}))).toContain("refused its access token");
    expect(await health(answer(502, {}))).toContain("HTTP 502");
    expect(await health(async () => Promise.reject(new Error("timeout")))).toBe(
      "The Worker can't be reached"
    );
  });

  const config = { url: "https://runner.example.workers.dev" };

  test("checks the URL is a runner Worker that takes the token", async () => {
    const api = mockApi({
      [`GET ${config.url}/runner`]: [200, { runner: "chealt-harness", ready: true }],
    });
    await createProviders({ fetch: api.fetch }).verifiers.cloudflare({ config, secret: "tok" });
    expect(api.calls[0].headers.authorization).toBe("Bearer tok");

    const refused = mockApi({ [`GET ${config.url}/runner`]: [401, { error: "Unauthorized" }] });
    await expect(
      createProviders({ fetch: refused.fetch }).verifiers.cloudflare({ config, secret: "bad" })
    ).rejects.toThrow("the token is invalid or expired");

    const other = mockApi({ [`GET ${config.url}/runner`]: [200, { hello: "world" }] });
    await expect(
      createProviders({ fetch: other.fetch }).verifiers.cloudflare({ config, secret: "tok" })
    ).rejects.toThrow("is not a chealt-harness runner Worker");
  });

  test("starts the job in the Worker", async () => {
    const api = mockApi({ [`POST ${config.url}/runner/jobs`]: [202, { jobId: job.id }] });
    await createProviders({ fetch: api.fetch }).dispatchers.cloudflare({
      job,
      runner: { config },
      secret: "tok",
    });
    expect(api.calls[0]).toMatchObject({
      method: "POST",
      headers: { authorization: "Bearer tok" },
      body: { jobId: "job123", sessionId: "s1" },
    });

    const failing = mockApi({ [`POST ${config.url}/runner/jobs`]: [503, { error: "down" }] });
    await expect(
      createProviders({ fetch: failing.fetch }).dispatchers.cloudflare({
        job,
        runner: { config },
        secret: "tok",
      })
    ).rejects.toThrow("Cloudflare runner job job123: HTTP 503 (down)");
  });
});
