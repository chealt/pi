import { describe, expect, test } from "bun:test";
import {
  harnessWork,
  sessionItems,
  uniqueWorkItems,
  unlistedWorkItems,
  withSessions,
  workItem,
} from "../src/lib/harness-work.js";

describe("workItem", () => {
  test.each([
    [
      "https://github.com/chealt/pi/issues/7",
      { source: "github", identifier: "chealt/pi#7", url: "https://github.com/chealt/pi/issues/7" },
    ],
    [
      "https://github.com/chealt/pi/pull/8#issuecomment-1",
      { source: "github", identifier: "chealt/pi#8", url: "https://github.com/chealt/pi/pull/8" },
    ],
    [
      { ref: "bitbucket.org/acme/app#9", url: "https://bitbucket.org/acme/app/pull-requests/9" },
      {
        source: "bitbucket",
        identifier: "acme/app#9",
        url: "https://bitbucket.org/acme/app/pull-requests/9",
      },
    ],
    [
      { ref: "TEAM-12", url: "https://acme.atlassian.net/browse/TEAM-12" },
      { source: "jira", identifier: "TEAM-12", url: "https://acme.atlassian.net/browse/TEAM-12" },
    ],
    [
      "https://linear.app/chealt/issue/ENG-42/fix-the-build",
      {
        source: "linear",
        identifier: "ENG-42",
        url: "https://linear.app/chealt/issue/ENG-42",
      },
    ],
    [{ ref: "chealt/pi#5" }, { source: "github", identifier: "chealt/pi#5" }],
    [{ ref: "bitbucket.org/acme/app#6" }, { source: "bitbucket", identifier: "acme/app#6" }],
    [{ ref: "TEAM-14" }, { source: "jira", identifier: "TEAM-14" }],
  ])("reads %o", (artifact, expected) => {
    expect(workItem("issue", artifact)).toEqual({ kind: "issue", ...expected });
  });

  test("ignores what names no issue or PR", () => {
    expect(workItem("issue", "#7")).toBeUndefined();
    expect(workItem("issue", "https://example.com/x")).toBeUndefined();
    expect(workItem("issue", { ref: "main" })).toBeUndefined();
  });
});

describe("harnessWork", () => {
  const sessions = [
    {
      id: "old",
      timestamp: "2026-01-01T00:00:00Z",
      metadata: {
        origin: { runtime: "github-actions", repo: "chealt/pi" },
        artifacts: { issues: ["https://github.com/chealt/pi/issues/7"] },
        artifactEvents: [
          { kind: "pr", action: "merged", ref: "chealt/pi#8", toolCallId: "c1" },
          { kind: "commit", action: "created", ref: "abc1234", toolCallId: "c1" },
        ],
      },
    },
    {
      id: "new",
      timestamp: "2026-01-02T00:00:00Z",
      running: true,
      metadata: {
        origin: { runtime: "bitbucket-pipelines", repo: "acme/app" },
        artifactEvents: [
          {
            kind: "issue",
            action: "commented",
            ref: "chealt/pi#7",
            url: "https://github.com/chealt/pi/issues/7#issuecomment-2",
            toolCallId: "c2",
          },
          { kind: "issue", action: "created", ref: "TEAM-12", toolCallId: "c3" },
        ],
      },
    },
    { id: "bare", timestamp: "2025-12-31T00:00:00Z", needsResume: true },
    {
      id: "asking",
      timestamp: "2025-12-30T00:00:00Z",
      metadata: {
        waitingForUser: true,
        artifactEvents: [{ kind: "issue", action: "commented", ref: "o/r#1", toolCallId: "c" }],
      },
    },
  ];

  test("collects repos, most recent first, and every session per item", () => {
    expect(harnessWork(sessions)).toEqual({
      repos: [
        { host: "bitbucket.org", repo: "acme/app" },
        { host: "github.com", repo: "chealt/pi" },
        { host: "github.com", repo: "o/r" },
      ],
      items: [
        {
          source: "github",
          kind: "issue",
          identifier: "chealt/pi#7",
          url: "https://github.com/chealt/pi/issues/7",
          updatedAt: "2026-01-02T00:00:00Z",
          sessions: [
            { id: "new", status: "running", done: false },
            { id: "old", status: "idle", done: false },
          ],
        },
        {
          source: "jira",
          kind: "issue",
          identifier: "TEAM-12",
          updatedAt: "2026-01-02T00:00:00Z",
          sessions: [{ id: "new", status: "running", done: false }],
        },
        {
          source: "github",
          kind: "pr",
          identifier: "chealt/pi#8",
          updatedAt: "2026-01-01T00:00:00Z",
          sessions: [{ id: "old", status: "idle", done: true }],
        },
        {
          source: "github",
          kind: "issue",
          identifier: "o/r#1",
          updatedAt: "2025-12-30T00:00:00Z",
          // Its last reply asks the user something.
          sessions: [{ id: "asking", status: "waiting", done: false }],
        },
      ],
    });
  });

  test("collects repositories from commit artifacts", () => {
    expect(
      harnessWork([
        {
          id: "commits",
          timestamp: "2026-01-01T00:00:00Z",
          metadata: {
            artifacts: {
              commits: [
                "https://github.com/chealt/other/commit/0123456789abcdef0123456789abcdef01234567",
                { ref: "abc1234", repo: "acme/app", host: "bitbucket.org" },
              ],
            },
          },
        },
      ]).repos
    ).toEqual([
      { host: "github.com", repo: "chealt/other" },
      { host: "bitbucket.org", repo: "acme/app" },
    ]);
  });

  test("keeps an artifact's title and the latest session or event time", () => {
    const [item] = harnessWork([
      {
        id: "titled",
        timestamp: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-04T00:00:00Z",
        metadata: {
          artifacts: {
            issues: [
              {
                ref: "chealt/pi#7",
                url: "https://github.com/chealt/pi/issues/7",
                title: "Support week dates",
                timestamp: "2026-01-03T00:00:00Z",
              },
            ],
          },
        },
      },
    ]).items;
    expect(item).toMatchObject({
      identifier: "chealt/pi#7",
      title: "Support week dates",
      updatedAt: "2026-01-04T00:00:00Z",
    });
  });

  test("clears done when a session reopens the item", () => {
    const [item] = harnessWork([
      {
        id: "reopen",
        timestamp: "2026-01-01T00:00:00Z",
        metadata: {
          artifactEvents: [
            { kind: "issue", action: "closed", ref: "chealt/pi#7", toolCallId: "c1" },
            { kind: "issue", action: "reopened", ref: "chealt/pi#7", toolCallId: "c2" },
          ],
        },
      },
    ]).items;
    expect(item.sessions).toEqual([{ id: "reopen", status: "idle", done: false }]);
  });

  test("reads only the most recent sessions", () => {
    expect(harnessWork(sessions, { limit: 1 }).items.map((item) => item.identifier)).toEqual([
      "chealt/pi#7",
      "TEAM-12",
    ]);
  });

  test("is empty without sessions", () => {
    expect(harnessWork(undefined)).toEqual({ repos: [], items: [] });
  });
});

describe("sessionItems", () => {
  const work = {
    items: [
      {
        source: "github",
        kind: "issue",
        identifier: "chealt/pi#7",
        url: "https://github.com/chealt/pi/issues/7",
        updatedAt: "2026-01-02T00:00:00Z",
        sessions: [{ id: "s1", status: "running", done: false }],
      },
      {
        source: "github",
        kind: "pr",
        identifier: "chealt/pi#8",
        url: "https://github.com/chealt/pi/pull/8",
        updatedAt: "2026-01-01T00:00:00Z",
        sessions: [{ id: "s2", status: "idle", done: true }],
      },
    ],
  };

  test("normalizes issues and PRs, open unless every session closed them", () => {
    const [issue] = sessionItems(work, "issue");
    expect(issue).toMatchObject({
      id: "github:chealt/pi#7",
      kind: "issue",
      source: "github",
      sourceLabel: "GitHub",
      identifier: "chealt/pi#7",
      title: "chealt/pi#7",
      detail: "chealt/pi",
      url: "https://github.com/chealt/pi/issues/7",
      state: "Open",
      stateType: "open",
      updatedAt: "2026-01-02T00:00:00Z",
      sessions: [
        {
          id: "s1",
          status: "running",
          finished: false,
          url: "/sessions/s1",
        },
      ],
    });
    const [pr] = sessionItems(work, "pr");
    expect(pr).toMatchObject({
      id: "github:pr:chealt/pi#8",
      kind: "pr",
      identifier: "chealt/pi#8",
      state: "Closed",
      stateType: "closed",
      fromSessions: true,
      checks: "none",
      review: "none",
    });
  });

  test("uses a recorded title over the identifier", () => {
    const [issue] = sessionItems(
      {
        items: [
          {
            source: "jira",
            kind: "issue",
            identifier: "TEAM-12",
            title: "Support week dates",
            url: "https://acme.example/browse/TEAM-12",
            sessions: [{ id: "s1", status: "idle", done: false }],
          },
        ],
      },
      "issue"
    );
    expect(issue).toMatchObject({
      sourceLabel: "Jira",
      identifier: "TEAM-12",
      title: "Support week dates",
    });
  });

  test("drops session items a tracker source already returned", () => {
    const known = [{ source: "github", kind: "issue", identifier: "chealt/pi#7" }];
    expect(uniqueWorkItems(sessionItems(work, "issue"), known)).toEqual([]);
    expect(uniqueWorkItems(sessionItems(work, "pr"), known)).toHaveLength(1);
  });
});

describe("unlistedWorkItems", () => {
  const work = harnessWork([
    {
      id: "s1",
      metadata: { artifacts: { prs: ["https://github.com/chealt/pi/pull/325"] } },
    },
  ]);
  const source = { id: "github" };

  test("leaves out a pull request its source answered without", () => {
    expect(unlistedWorkItems(work, "pr", [{ source, prs: [] }])).toEqual([]);
  });

  test("keeps it when its source failed or is not configured", () => {
    expect(unlistedWorkItems(work, "pr", [{ source, prs: [], error: "403" }])).toHaveLength(1);
    expect(unlistedWorkItems(work, "pr", [])).toHaveLength(1);
  });

  test("keeps an issue its source was not asked about, but none without a link", () => {
    const issues = harnessWork([
      {
        id: "s1",
        metadata: {
          artifacts: {
            issues: [{ ref: "UTF-8" }, { ref: "OPS-7", url: "https://a.example/browse/OPS-7" }],
          },
        },
      },
    ]);
    const results = [{ source: { id: "jira" }, issues: [] }];
    expect(unlistedWorkItems(issues, "issue", results)).toEqual([]);
    expect(
      unlistedWorkItems(issues, "issue", results, { asked: () => false }).map(
        (item) => item.identifier
      )
    ).toEqual(["OPS-7"]);
  });
});

describe("withSessions", () => {
  const work = {
    items: [
      {
        source: "github",
        kind: "issue",
        identifier: "chealt/pi#7",
        sessions: [
          { id: "idle", status: "idle", done: false },
          { id: "closed-it", status: "idle", done: true },
          { id: "waiting", status: "waiting", done: true },
        ],
      },
    ],
  };

  test("marks a session unfinished until it is idle and merged or closed the issue", () => {
    const [worked, other] = withSessions(
      [
        { id: "github:chealt/pi#7", source: "github", kind: "issue", identifier: "chealt/pi#7" },
        { id: "github:chealt/pi#9", source: "github", kind: "issue", identifier: "chealt/pi#9" },
      ],
      work
    );
    expect(worked.sessions).toEqual([
      { id: "idle", status: "idle", finished: false, url: "/sessions/idle" },
      { id: "closed-it", status: "idle", finished: true, url: "/sessions/closed-it" },
      { id: "waiting", status: "waiting", finished: false, url: "/sessions/waiting" },
    ]);
    expect(other).not.toHaveProperty("sessions");
  });

  test("matches by source too", () => {
    const [issue] = withSessions(
      [{ id: "jira:1", source: "jira", kind: "issue", identifier: "chealt/pi#7" }],
      work
    );
    expect(issue).not.toHaveProperty("sessions");
  });
});
