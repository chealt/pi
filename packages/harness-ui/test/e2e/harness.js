import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHarnessHandler } from "@chealt/harness-server";
import {
  MemorySessionStore,
  appendArtifactEvents,
  appendArtifacts,
} from "@chealt/harness-store/interface";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";

// A harness server for the end-to-end tests: an in-memory store, a fake model
// and seeded sessions, so every run renders the same pages. Run with
// Bun; `HARNESS_E2E_PORT` sets the port and the token is "e2e".

const TOKEN = "e2e";
const port = Number(process.env.HARNESS_E2E_PORT ?? 4417);

// A fixed working directory, not a temporary one, so the sessions list
// shows the same path in every screenshot. Cleared first in case a run
// didn't stop cleanly.
const cwd = "/tmp/harness-ui-e2e";
rmSync(cwd, { recursive: true, force: true });
mkdirSync(cwd, { recursive: true });
// Deterministic input for the fixture's tool call, so its result is the same
// in every screenshot.
writeFileSync(join(cwd, "NOTES.md"), "The fixture notes.\n");
const agentDir = join(cwd, ".agent");
const faux = fauxProvider({ models: [{ id: "plain" }] });
const modelRuntime = await ModelRuntime.create({
  modelsPath: null,
  authPath: join(agentDir, "auth.json"),
});
modelRuntime.registerNativeProvider(faux.provider);

const store = new MemorySessionStore();
const handler = createHarnessHandler({
  store,
  cwd,
  token: TOKEN,
  configDefaults: { model: `${faux.getModel().provider}/plain` },
  harnessOptions: {
    agentDir,
    modelRuntime,
    builtinExtensions: false,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    },
    settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted: false }),
  },
});

// Seeded through the handler before the server listens, so the app never
// sees an empty harness.
const harnessFetch = (path, init = {}) =>
  handler.fetch(
    new Request(`http://fixture${path}`, {
      ...init,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    })
  );

// The session starts at a fixed time, so its title (the time it started)
// is the same in every screenshot.
const RealDate = Date;
const SEEDED_AT = RealDate.parse("2026-01-01T09:00:00Z");
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length === 0 ? [SEEDED_AT] : args));
  }

  static now() {
    return SEEDED_AT;
  }
};

faux.setResponses([
  fauxAssistantMessage(
    [
      fauxThinking("The user wants a greeting. I'll read the notes first, then say hello."),
      fauxToolCall("read", { path: "NOTES.md" }),
    ],
    { stopReason: "toolUse" }
  ),
  fauxAssistantMessage(fauxToolCall("bash", { command: "echo ready" }), { stopReason: "toolUse" }),
  fauxAssistantMessage(fauxToolCall("read", { path: "NOTES.md" }), { stopReason: "toolUse" }),
  fauxAssistantMessage("Hello! The fixture session is ready."),
]);
const session = await (await harnessFetch("/sessions", { method: "POST" })).json();
await harnessFetch(`/sessions/${session.id}/prompt`, {
  method: "POST",
  body: JSON.stringify({ text: "Say hello" }),
});
await handler.idle(session.id);
// The messages re-timed: each reply a few seconds after the last message,
// each tool call taking a planned time (ms), so the side panel's bars have
// the same widths in every screenshot, and each reply the same token use
// and cost.
const DURATIONS = [2000, 6000, 1000];
const REPLY_AFTER = 5000;
{
  let time = SEEDED_AT;
  let calls = 0;
  const retimed = store.read(session.id).map((entry) => {
    const role = entry?.type === "message" ? entry.message?.role : undefined;
    if (role === "assistant") {
      time += REPLY_AFTER;
      const usage = {
        input: 1200,
        output: 340,
        cacheRead: 8000,
        cacheWrite: 0,
        totalTokens: 9540,
        cost: { input: 0.0036, output: 0.0051, cacheRead: 0.0024, cacheWrite: 0, total: 0.0111 },
      };
      return {
        ...entry,
        timestamp: new RealDate(time).toISOString(),
        message: { ...entry.message, usage },
      };
    } else if (role === "toolResult") {
      time += DURATIONS[calls] ?? 0;
      calls += 1;
    } else if (role !== "user") {
      return entry;
    }
    return { ...entry, timestamp: new RealDate(time).toISOString() };
  });
  store.write(session.id, retimed);
}
// Artifacts, as a session that opened a pull request would record them,
// and what its tool call did to each, so the side panel links every event
// to the call.
const commit = "0123456789abcdef0123456789abcdef01234567";
const commitUrl = `https://github.com/chealt/pi/commit/${commit}`;
const issueUrl = "https://github.com/chealt/pi/issues/301";
const prUrl = "https://github.com/chealt/pi/pull/325";
appendArtifacts(store, session.id, {
  commits: [commitUrl],
  issues: [issueUrl],
  prs: [prUrl],
});
const toolCallId = store
  .read(session.id)
  .flatMap((entry) =>
    entry?.type === "message" && Array.isArray(entry.message?.content) ? entry.message.content : []
  )
  .find((part) => part?.type === "toolCall")?.id;
appendArtifactEvents(store, session.id, [
  { kind: "commit", action: "created", ref: commit, url: commitUrl, toolCallId },
  { kind: "commit", action: "pushed", ref: commit, url: commitUrl, toolCallId },
  { kind: "issue", action: "created", ref: "chealt/pi#301", url: issueUrl, toolCallId },
  { kind: "pr", action: "created", ref: "chealt/pi#325", url: prUrl, toolCallId },
  {
    kind: "pr",
    action: "commented",
    ref: "chealt/pi#325",
    url: `${prUrl}#issuecomment-1`,
    toolCallId,
  },
]);
// Two earlier sessions, stored without running them, so the session list
// shows several: each a header (as the harness writes it) and a first
// prompt, in a directory of its own.
const [seededHeader] = store.read(session.id);
for (const [index, { id, cwd: directory, prompt }] of [
  { id: "seeded-docs", cwd: join(cwd, "docs"), prompt: "Proofread the README" },
  { id: "seeded-tests", cwd: join(cwd, "tests"), prompt: "Add a test for the date parser" },
].entries()) {
  const timestamp = new RealDate(SEEDED_AT - (index + 1) * 3_600_000).toISOString();
  store.write(id, [
    { ...seededHeader, id, cwd: directory, timestamp },
    {
      type: "message",
      id: `${id}-prompt`,
      parentId: null,
      timestamp,
      message: { role: "user", content: [{ type: "text", text: prompt }], timestamp: 0 },
    },
  ]);
}
// An earlier session whose agent ended its turn asking the user something:
// listed as waiting for them, and on the dashboard's attention list.
{
  const timestamp = new RealDate(SEEDED_AT - 3 * 3_600_000).toISOString();
  store.write("seeded-question", [
    { ...seededHeader, id: "seeded-question", cwd: join(cwd, "parser"), timestamp },
    {
      type: "message",
      id: "seeded-question-prompt",
      parentId: null,
      timestamp,
      message: {
        role: "user",
        content: [{ type: "text", text: "Support week dates in the parser" }],
        timestamp: 0,
      },
    },
    {
      type: "message",
      id: "seeded-question-reply",
      parentId: "seeded-question-prompt",
      timestamp,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Should it accept ISO weeks like 2026-W05 too?" }],
        stopReason: "stop",
        timestamp: 0,
      },
    },
  ]);
}
globalThis.Date = RealDate;
// Mock issue trackers for /issues and /: Linear GraphQL, GitHub REST and Jira
// REST endpoints, so the pages render deterministic issues without calling
// out. The tokens belong to "atikenny" on GitHub and Ada on Linear and Jira.
const viewers = { github: "atikenny", linear: "user-ada", jira: "acc-ada" };
const linearIssues = [
  {
    id: "lin-1",
    identifier: "ENG-42",
    title: "Fix the build",
    url: "https://linear.app/chealt/issue/ENG-42/fix-the-build",
    priorityLabel: "Urgent",
    updatedAt: "2026-01-03T09:00:00Z",
    state: { name: "In Progress", type: "started" },
    assignee: { id: "user-ada", name: "Ada" },
    team: { key: "ENG", name: "Engineering" },
    project: { name: "Harness" },
    labels: { nodes: [{ name: "bug" }, { name: "ui" }] },
  },
  {
    id: "lin-2",
    identifier: "ENG-43",
    title: "Tidy the docs",
    url: "https://linear.app/chealt/issue/ENG-43/tidy-the-docs",
    priorityLabel: "Medium",
    updatedAt: "2026-01-02T09:00:00Z",
    state: { name: "Todo", type: "unstarted" },
    assignee: null,
    team: { key: "ENG", name: "Engineering" },
    project: null,
    labels: { nodes: [] },
  },
];

// Ten more unassigned Linear issues, only in the dashboard's query (its
// filter leaves out completed and canceled states), so a bucket has more than the home page shows.
const moreLinearIssues = Array.from({ length: 10 }, (_, index) => ({
  id: `lin-more-${index}`,
  identifier: `ENG-${50 + index}`,
  title: `Backlog item ${index + 1}`,
  url: `https://linear.app/chealt/issue/ENG-${50 + index}`,
  priorityLabel: "Low",
  updatedAt: `2025-12-${String(10 + index).padStart(2, "0")}T09:00:00Z`,
  state: { name: "Backlog", type: "backlog" },
  assignee: null,
  team: { key: "ENG", name: "Engineering" },
  project: null,
  labels: { nodes: [] },
}));

const jiraIssues = [
  {
    id: "10001",
    key: "OPS-7",
    fields: {
      summary: "Rotate the API keys",
      status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
      assignee: { displayName: "Grace", accountId: "acc-grace" },
      labels: ["security"],
      project: { name: "Operations" },
      updated: "2026-01-02T12:00:00Z",
    },
  },
];

// Only the dashboard's query (statusCategory != Done) finds these: one in
// review assigned to Ada, one unassigned in OPS.
const moreJiraIssues = [
  {
    id: "10012",
    key: "OPS-12",
    fields: {
      summary: "Review the rollout plan",
      status: { name: "In Review", statusCategory: { key: "indeterminate" } },
      assignee: { displayName: "Ada", accountId: viewers.jira },
      labels: [],
      project: { name: "Operations" },
      updated: "2026-01-03T12:00:00Z",
    },
  },
  {
    id: "10015",
    key: "OPS-15",
    fields: {
      summary: "Archive old runbooks",
      status: { name: "To Do", statusCategory: { key: "new" } },
      assignee: null,
      labels: [],
      project: { name: "Operations" },
      updated: "2026-01-03T10:00:00Z",
    },
  },
];

const githubIssues = [
  // The issue the seeded session recorded (issueUrl): the harness worked on it.
  {
    number: 301,
    title: "Detect session artifacts",
    html_url: "https://github.com/chealt/pi/issues/301",
    state: "open",
    labels: [],
    updated_at: "2026-01-01T08:00:00Z",
  },
  {
    number: 455,
    title: "Integrate Linear issues into the Issues page",
    html_url: "https://github.com/chealt/pi/issues/455",
    state: "open",
    assignee: { login: "atikenny" },
    labels: [{ name: "enhancement" }],
    updated_at: "2026-01-01T09:00:00Z",
  },
  {
    number: 456,
    title: "A pull request, not an issue",
    html_url: "https://github.com/chealt/pi/pull/456",
    state: "open",
    updated_at: "2026-01-04T09:00:00Z",
    pull_request: { url: "https://api.github.com/repos/chealt/pi/pulls/456" },
  },
];

// A GitHub whose one PR's checks a test changes (POST /mock/live/checks with
// the new rollup state), for the dashboard's live updates. Only the app the
// live update test starts uses it, so the other tests' data stays put.
let liveChecks = "FAILURE";
const fetchLiveGithub = async (request, url) => {
  if (url.pathname === "/mock/live/checks") {
    liveChecks = await request.text();
    return new Response(null, { status: 204 });
  }
  const path = url.pathname.slice("/mock/live/github".length);
  if (path === "/user") {
    return Response.json({ login: viewers.github });
  }
  if (path === "/search/issues") {
    return Response.json({ items: [] });
  }
  if (path === "/graphql") {
    const pr = {
      number: 470,
      title: "Make the dashboard live",
      url: "https://github.com/chealt/pi/pull/470",
      state: "OPEN",
      updatedAt: "2026-01-03T00:00:00Z",
      isDraft: false,
      reviewDecision: "REVIEW_REQUIRED",
      author: { login: viewers.github },
      repository: { nameWithOwner: "chealt/pi" },
      reviewRequests: { nodes: [] },
      commits: {
        nodes: [
          {
            commit: {
              oid: "sha470",
              committedDate: "2026-01-03T00:00:00Z",
              statusCheckRollup: { state: liveChecks },
              checkSuites: { nodes: [] },
            },
          },
        ],
      },
    };
    return Response.json({ data: { mine: { nodes: [pr] }, review: { nodes: [] } } });
  }
  // No issues: /issues and /repos/…/issues.
  return Response.json([]);
};

const fetchIssues = async (request) => {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/mock/live/")) {
    return fetchLiveGithub(request, url);
  }
  if (url.pathname === "/mock/linear") {
    const body = await request.json().catch(() => ({}));
    if (request.headers.get("authorization") !== "linear-e2e") {
      return Response.json({ errors: [{ message: "Unauthorized" }] }, { status: 401 });
    }
    if (body.query?.includes("viewer")) {
      return Response.json({ data: { viewer: { id: viewers.linear } } });
    }
    if (!body.query?.includes("issues(")) {
      return Response.json({ errors: [{ message: "Unexpected query" }] });
    }
    const dashboard = JSON.stringify(body.variables?.filter ?? {}).includes('"nin"');
    return Response.json({
      data: {
        issues: { nodes: dashboard ? [...linearIssues, ...moreLinearIssues] : linearIssues },
      },
    });
  }
  if (url.pathname === "/mock/jira/rest/api/3/myself") {
    return Response.json({ accountId: viewers.jira });
  }
  if (url.pathname === "/mock/github/user") {
    return Response.json({ login: viewers.github });
  }
  if (url.pathname === "/mock/jira/rest/api/3/search/jql") {
    const expected = `Basic ${btoa("ada@example.com:jira-e2e")}`;
    if (request.headers.get("authorization") !== expected) {
      return Response.json({ errorMessages: ["Unauthorized"] }, { status: 401 });
    }
    const jql = url.searchParams.get("jql");
    if (
      jql !== 'project = "OPS"' &&
      jql !== 'statusCategory != Done AND ((project = "OPS") OR assignee = currentUser())'
    ) {
      return Response.json({ errorMessages: ["Unexpected JQL"] }, { status: 400 });
    }
    return Response.json({
      issues: jql.startsWith("statusCategory") ? [...jiraIssues, ...moreJiraIssues] : jiraIssues,
    });
  }
  // The user's assigned issues across repos: #455, already in chealt/pi.
  if (url.pathname === "/mock/github/issues") {
    return Response.json(
      githubIssues
        .filter((issue) => issue.assignee?.login === viewers.github)
        .map((issue) => ({
          ...issue,
          repository_url: "https://api.github.com/repos/chealt/pi",
        }))
    );
  }
  // A PR requesting the user's review that closes #455: for their review.
  if (url.pathname === "/mock/github/search/issues") {
    return Response.json({
      items: [
        {
          number: 460,
          repository_url: "https://api.github.com/repos/chealt/pi",
          body: "Closes #455",
        },
      ],
    });
  }
  // The dashboard's pull requests (src/lib/github-prs.js): one of the
  // user's with failing checks, one requesting their review and the one the
  // seeded session created.
  if (url.pathname === "/mock/github/graphql") {
    if (request.headers.get("authorization") !== "Bearer github-e2e") {
      return Response.json({ message: "Bad credentials" }, { status: 401 });
    }
    const body = await request
      .clone()
      .json()
      .catch(() => ({}));
    // Relative to the real clock, so the durations read the same in every
    // screenshot ("for 3 hours").
    const hoursAgo = (hours) => new RealDate(RealDate.now() - hours * 3_600_000).toISOString();
    // The default branches' CI (src/lib/github-ci.js): chealt/pi's CI
    // workflow failing twice in a row after a pass, its Docs passing.
    if (String(body.query ?? "").includes("DefaultBranchCi")) {
      const suite = (workflow, run, conclusion, at) => ({
        status: "COMPLETED",
        conclusion,
        workflowRun: {
          url: `https://github.com/chealt/pi/actions/runs/${run}`,
          createdAt: at,
          updatedAt: at,
          workflow: { name: workflow },
        },
      });
      const commits = [
        [suite("CI", 903, "FAILURE", hoursAgo(1)), suite("Docs", 904, "SUCCESS", hoursAgo(1))],
        [suite("CI", 902, "FAILURE", hoursAgo(3))],
        [suite("CI", 901, "SUCCESS", hoursAgo(5))],
      ];
      return Response.json({
        data: {
          repo0: {
            nameWithOwner: "chealt/pi",
            defaultBranchRef: {
              name: "main",
              target: {
                history: { nodes: commits.map((nodes) => ({ checkSuites: { nodes } })) },
              },
            },
          },
        },
      });
    }
    const pr = (number, author, state, reviewer, reviewDecision = "REVIEW_REQUIRED") => ({
      number,
      title: `Pull request ${number}`,
      url: `https://github.com/chealt/pi/pull/${number}`,
      state: "OPEN",
      updatedAt: "2026-01-03T00:00:00Z",
      isDraft: false,
      reviewDecision,
      author: { login: author },
      repository: { nameWithOwner: "chealt/pi" },
      reviewRequests: { nodes: reviewer ? [{ requestedReviewer: { login: reviewer } }] : [] },
      commits: {
        nodes: [
          {
            commit: {
              oid: `sha${number}`,
              committedDate: hoursAgo(2),
              statusCheckRollup: { state },
              checkSuites: { nodes: [] },
            },
          },
        ],
      },
    });
    return Response.json({
      data: {
        mine: { nodes: [pr(458, viewers.github, "FAILURE")] },
        review: { nodes: [pr(460, "ada", "SUCCESS", viewers.github)] },
        repos: { nodes: [] },
        // The seeded session's PR (#325): the user's, approved, checks pending.
        harness0: { pullRequest: pr(325, viewers.github, "PENDING", undefined, "APPROVED") },
      },
    });
  }
  if (url.pathname === "/mock/github/repos/chealt/pi/issues") {
    if (request.headers.get("authorization") !== "Bearer github-e2e") {
      return Response.json({ message: "Bad credentials" }, { status: 401 });
    }
    return Response.json(githubIssues);
  }
  return undefined;
};

// harness-cloud's GET /v1/runners for /runners, as it answers with device
// presence: an online device, one whose daemon stopped (disabled, with the
// reason), and an on-demand GitHub Actions runner. Each signed-in session
// gets its own copy, so parallel tests that add runners don't see each
// other's.
const baseRunners = [
  {
    id: "run-gh",
    kind: "github",
    label: "CI runner",
    config: { repository: "chealt/pi", workflow: "harness-runner.yml" },
    hasSecret: true,
    createdAt: "2026-01-01T09:00:00.000Z",
    available: true,
  },
  {
    id: "run-laptop",
    kind: "device",
    label: "Work laptop",
    config: { tokenId: "tok-laptop" },
    hasSecret: false,
    createdAt: "2026-01-01T09:00:00.000Z",
    available: true,
    lastSeenAt: "2026-01-04T08:59:30.000Z",
    host: "ada-laptop",
  },
  {
    id: "run-desktop",
    kind: "device",
    label: "Home desktop",
    config: { tokenId: "tok-desktop" },
    hasSecret: false,
    createdAt: "2026-01-01T09:00:00.000Z",
    available: false,
    reason: "The device's daemon stopped",
    lastSeenAt: "2026-01-03T18:00:00.000Z",
    host: "ada-desktop",
  },
  // runners.spec.js's live test stops its daemon (POST /mock/runners/:id/stop).
  {
    id: "run-buildbox",
    kind: "device",
    label: "Build box",
    config: { tokenId: "tok-buildbox" },
    hasSecret: false,
    createdAt: "2026-01-01T09:00:00.000Z",
    available: true,
    lastSeenAt: "2026-01-04T08:59:30.000Z",
    host: "build-box",
  },
];

const runnerLists = new Map();

/** The runner list of the signed-in session of `request`, seeded from `baseRunners`. */
const runnersFor = (request) => {
  const key = request.headers.get("cookie") ?? "";
  let list = runnerLists.get(key);
  if (list === undefined) {
    list = baseRunners.map((runner) => ({ ...runner, config: { ...runner.config } }));
    runnerLists.set(key, list);
  }
  return list;
};

// POST and DELETE change the list, with harness-cloud's checks for the
// runner kinds the page adds (README: Runners and jobs).
const addRunner = async (request, list) => {
  const body = await request.json().catch(() => ({}));
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  const refuse = (error) => Response.json({ error }, { status: 400 });
  const kind = text(body.kind);
  if (!["device", "github", "bitbucket", "cloudflare"].includes(kind)) {
    return refuse("kind must be one of device, github, bitbucket, cloudflare");
  }
  const label = text(body.label);
  if (label === "") {
    return refuse("Name the runner");
  }
  if (label.length > 99) {
    return refuse("Keep the name under 100 characters");
  }
  const input = body.config ?? {};
  let config;
  if (kind === "cloudflare") {
    let url;
    try {
      url = new URL(text(input.url));
    } catch {
      url = undefined;
    }
    if (url?.protocol !== "https:" || url.username !== "" || url.password !== "") {
      return refuse("expected config { url } with an https Worker URL");
    }
    if (url.search !== "" || url.hash !== "") {
      return refuse("config.url takes no query or fragment");
    }
    config = { url: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
  } else if (kind === "github") {
    const repository = text(input.repository);
    const workflow = text(input.workflow);
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || workflow === "") {
      return refuse("expected config { repository: owner/name, workflow, ref? }");
    }
    const ref = text(input.ref);
    config = { repository, workflow, ...(ref === "" ? {} : { ref }) };
  } else if (kind === "bitbucket") {
    const workspace = text(input.workspace);
    const repository = text(input.repository);
    const pipeline = text(input.pipeline);
    if (workspace === "" || repository === "" || pipeline === "") {
      return refuse("expected config { workspace, repository, pipeline, ref? }");
    }
    const ref = text(input.ref);
    config = { workspace, repository, pipeline, ...(ref === "" ? {} : { ref }) };
  } else {
    return refuse("config.tokenId must be one of your signed-in devices");
  }
  const secret = text(body.secret);
  if (secret === "") {
    return refuse(`A ${kind} runner needs its token as secret`);
  }
  const runner = {
    id: `run-${list.length + 1}-${Date.now()}`,
    kind,
    label,
    config,
    hasSecret: true,
    createdAt: new Date().toISOString(),
    available: true,
  };
  list.push(runner);
  return Response.json(
    {
      ...runner,
      token: `runner-token-${kind}`,
      tokenSecret: kind === "cloudflare" ? "HARNESS_RUNNER_TOKEN" : "CHEALT_SYNC_TOKEN",
    },
    { status: 201 }
  );
};

// Jobs continuing sessions (POST /v1/sessions/:id/continue), oldest first,
// per browser session like the runner lists. harness-cloud's dispatcher
// would start the runner; here the job stays queued, holding the session.
const jobLists = new Map();

/** The continuation jobs of the signed-in session of `request`. */
const jobsFor = (request) => {
  const key = request.headers.get("cookie") ?? "";
  let list = jobLists.get(key);
  if (list === undefined) {
    list = [];
    jobLists.set(key, list);
  }
  return list;
};

const continueSession = async (sessionId, request) => {
  const body = await request.json().catch(() => ({}));
  const runner = runnersFor(request).find((candidate) => candidate.id === body.runnerId);
  if (runner === undefined) {
    return Response.json({ error: "runnerId must be one of your runners" }, { status: 400 });
  }
  if (!runner.available) {
    return Response.json(
      { error: `${runner.label} is unavailable: ${runner.reason}`, code: "unavailable" },
      { status: 409 }
    );
  }
  const jobs = jobsFor(request);
  const open = jobs.find((job) => job.sessionId === sessionId && job.state === "queued");
  if (open !== undefined) {
    return Response.json(
      { error: `Session ${sessionId} already has job ${open.id} (queued)`, code: "busy" },
      { status: 409 }
    );
  }
  const job = { id: `job-${jobs.length + 1}`, sessionId, runnerId: runner.id, state: "queued" };
  jobs.push(job);
  return Response.json(job, { status: 201 });
};

const fetchCloud = (request) => {
  const url = new URL(request.url);
  if (url.pathname === "/v1/runners" && request.method === "GET") {
    return Response.json(runnersFor(request));
  }
  if (url.pathname === "/v1/runners" && request.method === "POST") {
    return addRunner(request, runnersFor(request));
  }
  // A device's heartbeat lapsing or reporting again: harness-cloud then
  // lists it disabled with the reason (#489), or available.
  const heartbeat = url.pathname.match(/^\/mock\/runners\/([^/]+)\/(stop|start)$/);
  if (heartbeat && request.method === "POST") {
    const runner = runnersFor(request).find((candidate) => candidate.id === heartbeat[1]);
    if (runner === undefined) {
      return Response.json({ error: "No such runner" }, { status: 404 });
    }
    if (heartbeat[2] === "stop") {
      Object.assign(runner, { available: false, reason: "The device is offline or asleep" });
    } else {
      runner.available = true;
      delete runner.reason;
    }
    return Response.json(runner);
  }
  if (url.pathname === "/v1/jobs" && request.method === "GET") {
    const sessionId = url.searchParams.get("sessionId");
    return Response.json(
      jobsFor(request)
        .filter((job) => job.sessionId === sessionId)
        .toReversed()
    );
  }
  const continuing = url.pathname.match(/^\/v1\/sessions\/([^/]+)\/continue$/);
  if (continuing && request.method === "POST") {
    return continueSession(decodeURIComponent(continuing[1]), request);
  }
  const removing = url.pathname.match(/^\/v1\/runners\/([^/]+)$/);
  if (removing && request.method === "DELETE") {
    const list = runnersFor(request);
    const index = list.findIndex((runner) => runner.id === decodeURIComponent(removing[1]));
    if (index === -1) {
      return Response.json({ error: "No such runner" }, { status: 404 });
    }
    const [{ id }] = list.splice(index, 1);
    return Response.json({ id, deleted: true });
  }
  return undefined;
};

// The "seeded-docs" session as harness-cloud lists it: pushed by the "Work laptop"
// device token, so its Continue button continues there.
const withDevice = async (request) => {
  const url = new URL(request.url);
  const response = await handler.fetch(request);
  if (request.method !== "GET" || url.pathname !== "/sessions" || !response.ok) {
    return response;
  }
  const sessions = await response.json();
  return Response.json(
    sessions.map((listed) =>
      listed.id === "seeded-docs" ? { ...listed, tokenId: "tok-laptop" } : listed
    )
  );
};

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch: async (request) =>
    (await fetchCloud(request)) ?? (await fetchIssues(request)) ?? withDevice(request),
});
console.warn(`End-to-end harness on ${server.url.href}`);

const stop = async () => {
  await handler.close();
  await server.stop(true);
  rmSync(cwd, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
