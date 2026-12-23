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
// the same widths in every screenshot.
const DURATIONS = [2000, 6000, 1000];
const REPLY_AFTER = 5000;
{
  let time = SEEDED_AT;
  let calls = 0;
  const retimed = store.read(session.id).map((entry) => {
    const role = entry?.type === "message" ? entry.message?.role : undefined;
    if (role === "assistant") {
      time += REPLY_AFTER;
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

const fetchIssues = async (request) => {
  const url = new URL(request.url);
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
    return Response.json({ issues: jiraIssues });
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
// reason), and an on-demand GitHub Actions runner.
const runners = [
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
];

const fetchCloud = (request) => {
  const url = new URL(request.url);
  if (url.pathname === "/v1/runners" && request.method === "GET") {
    return Response.json(runners);
  }
  return undefined;
};

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch: async (request) =>
    fetchCloud(request) ?? (await fetchIssues(request)) ?? handler.fetch(request),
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
