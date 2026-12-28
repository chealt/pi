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
import { createE2eCloud } from "./cloud.js";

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
  const QUESTION = [
    "The parser reads `YYYY-MM-DD` only, in **src/parse.js**. Week dates need:",
    "- a pattern for the week and its day\n- the first week's Monday, from the 4th of January",
    "```js\n// 2026-W05-1 is the Monday of week 5.\nconst WEEK = /^(\\d{4})-W(\\d{2})-([1-7])$/;\nconst monday = (year, week) => addDays(firstMonday(year), 7 * (week - 1));\n```",
    "```diff\n-  return parseDay(text);\n+  return parseWeek(text) ?? parseDay(text);\n```",
    "Should it accept ISO weeks like 2026-W05 too?",
  ].join("\n\n");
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
        // Formatted, so the screenshots and the contrast check cover Markdown.
        content: [{ type: "text", text: QUESTION }],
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

// A Bitbucket for the app dashboard.spec.js starts with only Bitbucket: one of
// the user's PRs failing its builds, one passing, one they review, and a
// failing pipeline on main.
const fetchBitbucket = (request, url) => {
  if (request.headers.get("authorization") !== `Basic ${btoa("ada@example.com:bitbucket-e2e")}`) {
    return Response.json({ type: "error" }, { status: 401 });
  }
  const hoursAgo = (hours) => new RealDate(RealDate.now() - hours * 3_600_000).toISOString();
  const me = { uuid: "{ada}" };
  const grace = { uuid: "{grace}" };
  const pr = (id, title, author, reviewers) => ({
    id,
    title,
    state: "OPEN",
    draft: false,
    updated_on: `2026-01-0${id}T00:00:00Z`,
    author,
    links: { html: { href: `https://bitbucket.org/acme/shop/pull-requests/${id}` } },
    source: { commit: { hash: `sha${id}` }, repository: { full_name: "acme/shop" } },
    destination: { repository: { full_name: "acme/shop" } },
    reviewers,
    participants: [],
  });
  const mine = [
    pr(1, "Speed up the checkout", me, [grace]),
    pr(2, "Show the delivery date", me, [grace]),
  ];
  const status = (state) => ({ values: [{ key: "build", state, updated_on: hoursAgo(2) }] });
  const answers = {
    "/user": me,
    "/workspaces/acme/pullrequests/{ada}": { values: mine },
    "/repositories/acme/shop/pullrequests": {
      values: [...mine, pr(3, "Validate the address form", grace, [me])],
    },
    "/repositories/acme/shop/commit/sha1/statuses": status("FAILED"),
    "/repositories/acme/shop/commit/sha2/statuses": status("SUCCESSFUL"),
    "/repositories/acme/shop/commit/sha3/statuses": status("INPROGRESS"),
    "/repositories/acme/shop": { mainbranch: { name: "main" } },
    "/repositories/acme/shop/pipelines": {
      values: [
        {
          build_number: 81,
          state: { name: "COMPLETED", result: { name: "FAILED" } },
          created_on: hoursAgo(3),
          completed_on: hoursAgo(3),
          target: {
            type: "pipeline_ref_target",
            ref_name: "main",
            selector: { type: "branches", pattern: "main" },
          },
        },
      ],
    },
  };
  const answer = answers[decodeURIComponent(url.pathname.slice("/mock/bitbucket".length))];
  return answer ? Response.json(answer) : Response.json({ type: "error" }, { status: 404 });
};

const html = (title, body) =>
  new Response(
    `<!doctype html><html lang="en"><title>${title}</title><main><h1>${title}</h1>${body}</main></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } }
  );

const fetchIssues = async (request) => {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/mock/bitbucket/")) {
    return fetchBitbucket(request, url);
  }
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
  // GitHub's pages for connecting its apps (issue-trackers.spec.js, runners.spec.js).
  if (url.pathname === "/mock/github-web/login/oauth/authorize") {
    const back = (query) =>
      `${url.searchParams.get("redirect_uri")}?${new URLSearchParams(query)}`.replaceAll(
        "&",
        "&amp;"
      );
    const state = url.searchParams.get("state");
    return html(
      "Authorize Harness",
      `<a href="${back({ code: "e2e", state })}">Authorize</a>
       <a href="${back({ error: "access_denied", state })}">Cancel</a>`
    );
  }
  if (url.pathname === "/mock/github-web/apps/harness-e2e/installations/new") {
    return html(
      "Install Harness",
      '<a href="http://localhost:4322/settings?connected=github&amp;setup_action=install">Install</a>'
    );
  }
  if (url.pathname === "/mock/github-web/apps/harness-runner-e2e/installations/new") {
    return html(
      "Install Harness Runner",
      '<a href="http://localhost:4322/runners?connected=github&amp;setup_action=install">Install</a>'
    );
  }
  if (url.pathname === "/mock/github/user/installations") {
    return Response.json({ installations: [{ id: 1 }] });
  }
  if (url.pathname === "/mock/github/user/installations/1/repositories") {
    return Response.json({
      repositories: [{ full_name: "chealt/pi", pushed_at: "2026-01-04T08:00:00Z" }],
    });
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
        // The seeded session's PR (#325) too: approved, checks pending.
        mine: {
          nodes: [
            pr(458, viewers.github, "FAILURE"),
            pr(325, viewers.github, "PENDING", undefined, "APPROVED"),
          ],
        },
        review: { nodes: [pr(460, "ada", "SUCCESS", viewers.github)] },
        repos: { nodes: [] },
        // The state of the PRs the sessions recorded.
        harness0: {
          pr325: {
            ...pr(325, viewers.github),
            commits: undefined,
            reviewDecision: undefined,
            reviewRequests: undefined,
          },
        },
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

// harness-cloud's API (/v1/...) for /runners and the session page's
// Continue button: a real harness-cloud in process (cloud.js), at a fixed
// time, where the "Work laptop" device pushed "seeded-docs". Each signed-in
// session gets its own, so parallel tests that add runners don't see each
// other's.
const clouds = new Map();
const cloudFor = (request) => {
  const key = request.headers.get("cookie") ?? "";
  if (!clouds.has(key)) {
    let clock = Date.parse("2026-01-04T08:59:30Z");
    clouds.set(
      key,
      createE2eCloud({
        now: () => clock,
        setNow: (at) => {
          clock = at;
        },
        githubUrl: `http://127.0.0.1:${port}/mock/github-web`,
        // harness-cloud only continues sessions it knows, so it has the one
        // without an origin runner too.
        sessions: [
          {
            id: "seeded-docs",
            cwd: join(cwd, "docs"),
            entries: [
              ...store.read("seeded-docs"),
              // The laptop's last turn left two files uncommitted.
              {
                type: "custom",
                id: "seeded-docs-git",
                parentId: "seeded-docs-prompt",
                timestamp: "2026-01-01T08:00:00.000Z",
                customType: "chealt-harness-git-state",
                data: { remote: null, branch: "readme", head: "abc", uncommitted: 2 },
              },
            ],
          },
          {
            id: "seeded-question",
            cwd: join(cwd, "parser"),
            entries: store.read("seeded-question"),
          },
        ],
      })
    );
  }
  return clouds.get(key);
};

const fetchCloud = async (request) => {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/v1/")) {
    return (await cloudFor(request)).fetch(request);
  }
  // runners.spec.js: a device's daemon reports, or its heartbeat lapses.
  const device = url.pathname.match(/^\/mock\/devices\/([^/]+)\/(heartbeat|lapse)$/);
  if (device && request.method === "POST") {
    const cloud = await cloudFor(request);
    if (cloud.hosts.includes(device[1])) {
      await cloud[device[2]](device[1]);
      return Response.json({ ok: true });
    }
  }
  return undefined;
};

// The "seeded-docs" session as harness-cloud lists it: pushed by the "Work
// laptop" device token, so its Continue button continues there.
const withDevice = async (request) => {
  const url = new URL(request.url);
  const response = await handler.fetch(request);
  if (request.method !== "GET" || url.pathname !== "/sessions" || !response.ok) {
    return response;
  }
  const { laptopTokenId } = await cloudFor(request);
  const sessions = await response.json();
  return Response.json(
    sessions.map((listed) =>
      listed.id === "seeded-docs" ? { ...listed, tokenId: laptopTokenId } : listed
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
