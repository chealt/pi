import { describe, expect, test } from "bun:test";
import nacl from "tweetnacl";
import { createProviders } from "../src/providers.js";
import { unseal } from "../src/sealed-box.js";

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

describe("GitHub repository setup", () => {
  const config = { repository: "chealt/app", workflow: "run.yml" };
  const repo = "https://api.github.com/repos/chealt/app";
  const pulls = `${repo}/pulls?state=open&head=chealt%3Achealt%2Fadd-run&base=trunk`;
  const file = `PUT ${repo}/contents/.github/workflows/run.yml`;
  const routes = {
    [`GET ${repo}`]: [200, { default_branch: "trunk" }],
    [`GET ${pulls}`]: [200, []],
    [`GET ${repo}/git/ref/heads/trunk`]: [200, { object: { sha: "abc" } }],
    [`POST ${repo}/git/refs`]: [201, {}],
    [file]: [201, {}],
    [`POST ${repo}/pulls`]: [201, { html_url: "https://github.com/chealt/app/pull/1" }],
  };
  const setupWith = (api) => createProviders({ fetch: api.fetch }).repositorySetup;

  test("opens a pull request with the workflow", async () => {
    const api = mockApi(routes);
    expect(await setupWith(api).openPullRequest({ config, secret: "t" })).toBe(
      "https://github.com/chealt/app/pull/1"
    );
    const sent = api.calls.filter(({ method }) => method !== "GET").map(({ body }) => body);
    expect(sent[0]).toEqual({ ref: "refs/heads/chealt/add-run", sha: "abc" });
    expect(sent[1].branch).toBe("chealt/add-run");
    expect(atob(sent[1].content)).toContain("chealt/pi/actions/continue@main");
    expect(sent[2]).toMatchObject({ head: "chealt/add-run", base: "trunk" });
  });

  test("uses an open pull request again, and resets the branch of a closed one", async () => {
    const open = mockApi({ ...routes, [`GET ${pulls}`]: [200, [{ html_url: "open" }]] });
    expect(await setupWith(open).openPullRequest({ config, secret: "t" })).toBe("open");
    expect(open.calls.every(({ method }) => method === "GET")).toBe(true);

    const branch = `PATCH ${repo}/git/refs/heads/chealt%2Fadd-run`;
    const closed = mockApi({
      ...routes,
      [`POST ${repo}/git/refs`]: [422, { message: "Reference already exists" }],
      [branch]: [200, {}],
    });
    await setupWith(closed).openPullRequest({ config, secret: "t" });
    expect(closed.calls.find(({ method }) => method === "PATCH").body).toEqual({
      sha: "abc",
      force: true,
    });
  });

  test("tells which permission is missing, and refuses a workflow that is no file", async () => {
    const api = mockApi({ ...routes, [file]: [403, { message: "nope" }] });
    await expect(setupWith(api).openPullRequest({ config, secret: "t" })).rejects.toThrow(
      "GitHub file .github/workflows/run.yml: the token lacks the permission (nope)"
    );
    await expect(
      setupWith(api).openPullRequest({ config: { ...config, workflow: "../a.yml" }, secret: "t" })
    ).rejects.toThrow("not the file name of a workflow");
  });

  test("stores a secret that only GitHub can read, and never replaces one", async () => {
    const keys = nacl.box.keyPair();
    const secret = `${repo}/actions/secrets/TOKEN`;
    const api = mockApi({
      [`GET ${repo}/actions/secrets/public-key`]: [
        200,
        { key_id: "k1", key: btoa(String.fromCharCode(...keys.publicKey)) },
      ],
      [`PUT ${secret}`]: [201, {}],
    });
    await setupWith(api).storeSecret({ config, secret: "t", name: "TOKEN", value: "chs_1" });
    const { body } = api.calls.at(-1);
    const sealed = Uint8Array.from(atob(body.encrypted_value), (char) => char.charCodeAt(0));
    expect(body.key_id).toBe("k1");
    expect(new TextDecoder().decode(unseal(sealed, keys))).toBe("chs_1");

    const taken = mockApi({ [`GET ${secret}`]: [200, { name: "TOKEN" }] });
    await expect(
      setupWith(taken).storeSecret({ config, secret: "t", name: "TOKEN", value: "chs_1" })
    ).rejects.toThrow("already has a TOKEN secret");
    expect(taken.calls).toHaveLength(1);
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
