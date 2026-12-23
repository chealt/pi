import { describe, expect, test } from "vitest";
import {
  artifactEventTag,
  artifactLinks,
  toolCallLinks,
  configUpdate,
  messagesFromEntries,
  originRepoHost,
  pickerValues,
  sessionStatus,
  sessionTitle,
  toolCallAnchor,
} from "../index.js";

const message = (message) => ({ type: "message", message });

describe("session view", () => {
  test("turns entries into transcript messages with tool results folded in", () => {
    const entries = [
      { type: "session", id: "s" },
      message({ role: "user", content: "Fix it" }),
      message({
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Hmm" },
          { type: "toolCall", id: "t1", name: "read", arguments: { path: "a" } },
          { type: "toolCall", id: "t2", name: "bash", arguments: { cmd: "x" } },
        ],
      }),
      message({ role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "ok" }] }),
      message({
        role: "toolResult",
        toolCallId: "t2",
        isError: true,
        content: [{ type: "text", text: "boom" }],
      }),
      message({ role: "assistant", content: [{ type: "text", text: "Done" }] }),
    ];
    expect(messagesFromEntries(entries)).toEqual([
      { role: "user", blocks: [{ type: "text", text: "Fix it" }] },
      {
        role: "assistant",
        blocks: [
          { type: "thinking", text: "Hmm" },
          {
            type: "tool",
            id: "t1",
            name: "read",
            arguments: { path: "a" },
            status: "done",
            result: "ok",
          },
          {
            type: "tool",
            id: "t2",
            name: "bash",
            arguments: { cmd: "x" },
            status: "error",
            error: "boom",
          },
        ],
      },
      { role: "assistant", blocks: [{ type: "text", text: "Done" }] },
    ]);
  });

  test("gives each assistant message its usage and each prompt its turn's", () => {
    const usage = (input, output, total) => ({
      input,
      output,
      cacheRead: 0,
      cacheWrite: 0,
      cost: { total },
    });
    const messages = messagesFromEntries([
      message({ role: "user", content: "One" }),
      message({
        role: "assistant",
        content: [{ type: "text", text: "a" }],
        usage: usage(10, 1, 0.1),
      }),
      message({
        role: "assistant",
        content: [{ type: "text", text: "b" }],
        usage: usage(20, 2, 0.2),
      }),
      message({ role: "user", content: "Two" }),
      message({ role: "assistant", content: [{ type: "text", text: "c" }] }),
    ]);
    const turn = { input: 30, output: 3, cacheRead: 0, cacheWrite: 0 };
    expect(messages.map((view) => view.usage)).toEqual([
      { ...turn, cost: expect.closeTo(0.3) },
      { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.1 },
      { input: 20, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0.2 },
      undefined,
      undefined,
    ]);
  });

  test("times tool calls by their message and their result", () => {
    const [assistant] = messagesFromEntries([
      {
        type: "message",
        timestamp: "1970-01-01T00:00:01.000Z",
        message: { role: "assistant", content: [{ type: "toolCall", id: "t", name: "bash" }] },
      },
      {
        type: "message",
        timestamp: "1970-01-01T00:00:03.000Z",
        message: { role: "toolResult", toolCallId: "t", content: [] },
      },
    ]);
    expect(assistant.blocks[0]).toMatchObject({ startedAt: 1000, endedAt: 3000, status: "done" });
  });

  test("shows an assistant error", () => {
    const entries = [message({ role: "assistant", content: [], errorMessage: "No credentials" })];
    expect(messagesFromEntries(entries)[0].blocks).toEqual([
      { type: "text", text: "No credentials" },
    ]);
  });

  test("titles a session by its first prompt", () => {
    expect(sessionTitle([message({ role: "user", content: [{ type: "text", text: "Hi" }] })])).toBe(
      "Hi"
    );
    expect(sessionTitle([message({ role: "user", content: "abcdef" })], 4)).toBe("abc…");
    expect(sessionTitle([])).toBeUndefined();
  });

  test("derives the session status", () => {
    expect(sessionStatus({ running: true })).toBe("running");
    expect(sessionStatus({ needsResume: true })).toBe("interrupted");
    expect(sessionStatus({})).toBe("finished");
    expect(sessionStatus({ waiting: true })).toBe("waiting");
    // A run that started again, or was interrupted, is no longer waiting.
    expect(sessionStatus({ running: true, waiting: true })).toBe("running");
    expect(sessionStatus({ needsResume: true, waiting: true })).toBe("interrupted");
  });

  test("maps between the harness config and the pickers", () => {
    expect(pickerValues({ model: "a/x", thinking: "low", tools: { allow: ["read"] } })).toEqual({
      model: "a/x",
      thinking: "low",
      tools: ["read"],
    });
    expect(configUpdate({ model: "", thinking: "high", tools: [] })).toEqual({
      thinking: "high",
      tools: { allow: [] },
    });
  });

  test("turns artifacts into groups of links", () => {
    const groups = artifactLinks(
      {
        commits: [
          "0123456789abcdef0123456789abcdef01234567",
          "0123456789abcdef",
          "https://github.com/a/b/commit/fedcba9876543210fedcba9876543210fedcba98",
          "https://github.com/a/b/commit/fedcba9",
          "nope",
        ],
        issues: ["#3", { url: "https://github.com/a/b/issues/4", title: "Bug" }],
        prs: ["https://github.com/a/b/pull/5", "javascript:alert(1)"],
      },
      { repo: "chealt/pi" }
    );
    expect(groups).toEqual([
      {
        kind: "commits",
        label: "Commits",
        links: [
          {
            label: "0123456",
            href: "https://github.com/chealt/pi/commit/0123456789abcdef0123456789abcdef01234567",
          },
          // GitHub serves commit pages by full SHA only.
          { label: "0123456" },
          {
            label: "fedcba9",
            href: "https://github.com/a/b/commit/fedcba9876543210fedcba9876543210fedcba98",
          },
          { label: "fedcba9" },
          { label: "nope" },
        ],
      },
      {
        kind: "issues",
        label: "Issues",
        links: [
          { label: "#3", href: "https://github.com/chealt/pi/issues/3" },
          { label: "Bug", href: "https://github.com/a/b/issues/4" },
        ],
      },
      {
        kind: "prs",
        label: "Pull requests",
        links: [
          { label: "#5", href: "https://github.com/a/b/pull/5" },
          { label: "javascript:alert(1)" },
        ],
      },
    ]);
  });

  test("links a Bitbucket Pipelines session's references to bitbucket.org", () => {
    const origin = { runtime: "bitbucket-pipelines", repo: "chealt/pi", runId: "7" };
    expect(originRepoHost(origin)).toBe("bitbucket.org");
    expect(originRepoHost({ runtime: "github-actions" })).toBeUndefined();
    expect(originRepoHost(undefined)).toBeUndefined();
    const [group] = artifactLinks(
      { prs: [{ number: 3 }] },
      { repo: origin.repo, host: originRepoHost(origin) }
    );
    expect(group.links[0].href).toBe("https://bitbucket.org/chealt/pi/pull-requests/3");
  });

  test("leaves out empty kinds, and links nothing without a repo", () => {
    expect(artifactLinks(undefined)).toEqual([]);
    expect(artifactLinks({ commits: [], issues: "x" })).toEqual([]);
    expect(artifactLinks({ commits: ["0123456789"] })).toEqual([
      { kind: "commits", label: "Commits", links: [{ label: "0123456" }] },
    ]);
  });

  test("reads a detected commit's ref as its SHA and links it once pushed", () => {
    const url = "https://github.com/chealt/pi/commit/1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
    const detected = { type: "commit", ref: "1a2b3c4", branch: "agent/x" };
    const commits = [
      detected,
      // Recorded by older versions, with the abbreviated SHA GitHub doesn't serve.
      { ...detected, repo: "chealt/pi", url: "https://github.com/chealt/pi/commit/1a2b3c4" },
      { ...detected, repo: "chealt/pi", url },
    ];
    expect(artifactLinks({ commits }, { repo: "chealt/pi" })).toEqual([
      { kind: "commits", label: "Commits", links: [{ label: "1a2b3c4", href: url }] },
    ]);
  });

  test("doesn't link a detected commit that was never pushed", () => {
    const commits = [{ type: "commit", ref: "1a2b3c4", branch: "agent/x" }];
    expect(artifactLinks({ commits }, { repo: "chealt/pi" })).toEqual([
      { kind: "commits", label: "Commits", links: [{ label: "1a2b3c4" }] },
    ]);
  });

  test("links an artifact to every tool call that touched it, in log order", () => {
    const issues = [{ number: 7 }, { number: 8 }];
    const events = [
      // Commented on first, created later: both calls link, in log order.
      {
        kind: "issue",
        action: "commented",
        ref: "chealt/pi#7",
        url: "https://github.com/chealt/pi/issues/7#issuecomment-1",
        toolCallId: "call_0",
      },
      {
        kind: "issue",
        action: "created",
        ref: "chealt/pi#7",
        url: "https://github.com/chealt/pi/issues/7",
        toolCallId: "call_1",
      },
      // The same call and action again is listed once.
      {
        kind: "issue",
        action: "created",
        ref: "chealt/pi#7",
        url: "https://github.com/chealt/pi/issues/7",
        toolCallId: "call_1",
      },
      {
        kind: "issue",
        action: "closed",
        ref: "chealt/pi#7",
        url: "https://github.com/chealt/pi/issues/7",
        toolCallId: "call_1",
      },
      // A PR with the same number is not this issue.
      { kind: "pr", action: "created", ref: "chealt/pi#8", toolCallId: "call_2" },
    ];
    expect(artifactLinks({ issues }, { repo: "chealt/pi", events })).toEqual([
      {
        kind: "issues",
        label: "Issues",
        links: [
          {
            label: "#7",
            href: "https://github.com/chealt/pi/issues/7",
            toolCalls: [
              { action: "commented", anchor: "#tool-call_0" },
              { action: "created", anchor: "#tool-call_1" },
              { action: "closed", anchor: "#tool-call_1" },
            ],
          },
          { label: "#8", href: "https://github.com/chealt/pi/issues/8" },
        ],
      },
    ]);
  });

  test("matches commits by SHA prefix, also from commit URLs, and ignores other events", () => {
    const events = [
      { kind: "commit", action: "created", ref: "0123456", toolCallId: "call_1" },
      { kind: "commit", action: "created", ref: "fedcba9", toolCallId: "call_2" },
      { kind: "commit", action: "created", ref: "9999999", toolCallId: "call_3" },
      { kind: "branch", action: "pushed", ref: "main", toolCallId: "call_4" },
    ];
    const [commits] = artifactLinks(
      {
        commits: [
          "0123456789abcdef",
          { ref: "abcdef0" },
          "https://github.com/chealt/pi/commit/fedcba9876543210",
        ],
      },
      { repo: "chealt/pi", events }
    );
    expect(commits.links.map((link) => link.toolCalls?.map((call) => call.anchor))).toEqual([
      ["#tool-call_1"],
      undefined,
      ["#tool-call_2"],
    ]);
    expect(artifactLinks({ commits: ["0123456"] }, { events: "bad" })[0].links[0].toolCalls).toBe(
      undefined
    );
  });
});

describe("toolCallAnchor", () => {
  test("is the element id of a tool call in the session log", () => {
    expect(toolCallAnchor("toolu_1")).toBe("tool-toolu_1");
  });
});

describe("artifactEventTag", () => {
  test("labels artifact events as tags", () => {
    const tag = (event) => artifactEventTag({ toolCallId: "t", ...event });
    expect(tag({ kind: "commit", action: "created", ref: "0123456789" })).toEqual({
      label: "commit 0123456",
    });
    expect(tag({ kind: "branch", action: "force-pushed", ref: "main" }).label).toBe(
      "force-pushed main"
    );
    expect(
      tag({ kind: "pr", action: "created", ref: "o/r#5", url: "https://github.com/o/r/pull/5" })
    ).toEqual({ label: "PR #5 created", href: "https://github.com/o/r/pull/5" });
    expect(tag({ kind: "issue", action: "commented", ref: "#7", url: "javascript:x" })).toEqual({
      label: "commented on issue #7",
    });
    expect(
      tag({
        kind: "issue",
        action: "created",
        ref: "TEAM-13",
        url: "https://acme.atlassian.net/browse/TEAM-13",
      })
    ).toEqual({
      label: "issue TEAM-13 created",
      href: "https://acme.atlassian.net/browse/TEAM-13",
    });
    expect(artifactEventTag({ kind: "pr" })).toBeUndefined();
    expect(artifactEventTag(undefined)).toBeUndefined();
    expect(artifactEventTag(null)).toBeUndefined();
  });
});

describe("messagesFromEntries artifact events", () => {
  test("puts artifact events on the tool calls that made them", () => {
    const [assistant] = messagesFromEntries([
      message({
        role: "assistant",
        content: [{ type: "toolCall", id: "t1", name: "bash", arguments: {} }],
      }),
      {
        type: "custom",
        customType: "session_artifact_events",
        data: {
          events: [
            { kind: "pr", action: "created", ref: "o/r#5", toolCallId: "t1" },
            { kind: "pr", action: "created", ref: "o/r#5", toolCallId: "t1" },
            { kind: "pr", action: "created", ref: "o/r#6", toolCallId: "nowhere" },
          ],
        },
      },
    ]);
    expect(assistant.blocks[0].events).toEqual([{ label: "PR #5 created" }]);
  });

  describe("toolCallLinks", () => {
    const assistant = (...content) => ({
      type: "message",
      message: { role: "assistant", content },
    });
    const call = (name, id) => ({ type: "toolCall", name, id, arguments: {} });

    // Just where each link goes and how it's named.
    const names = (groups) =>
      groups.map(({ name, links }) => ({
        name,
        links: links.map(({ label, anchor, description }) => ({ label, anchor, description })),
      }));
    // Just where each call sits: [start, length] per link, rounded.
    const places = (groups) =>
      groups.map(({ links }) =>
        links.map(({ start, length }) => [+start.toFixed(3), +length.toFixed(3)])
      );

    test("groups the metadata's tool calls by tool, numbered per tool, in equal slots untimed", () => {
      const groups = toolCallLinks([
        { name: "bash", toolCallId: "a" },
        { name: "read", toolCallId: "b" },
        { name: "bash", toolCallId: "c" },
        { name: "bash", toolCallId: "d" },
      ]);
      expect(names(groups)).toEqual([
        {
          name: "bash",
          links: [
            { label: "1", anchor: "#tool-a", description: "bash call 1" },
            { label: "2", anchor: "#tool-c", description: "bash call 2" },
            { label: "3", anchor: "#tool-d", description: "bash call 3" },
          ],
        },
        { name: "read", links: [{ label: "1", anchor: "#tool-b", description: "read call 1" }] },
      ]);
      expect(places(groups)).toEqual([
        [
          [0, 0.25],
          [0.5, 0.25],
          [0.75, 0.25],
        ],
        [[0.25, 0.25]],
      ]);
      expect(groups[0].links[0]).not.toHaveProperty("duration");
    });

    test("sizes timed calls by how long they ran, on tool time without the gaps between", () => {
      const groups = toolCallLinks([
        { name: "bash", toolCallId: "a", startedAt: 1000, endedAt: 4000 },
        // Ten seconds of the model thinking, left out.
        { name: "read", toolCallId: "b", startedAt: 14_000, endedAt: 15_000 },
        { name: "bash", toolCallId: "c", startedAt: 15_000, endedAt: 15_000 },
      ]);
      expect(places(groups)).toEqual([
        [
          [0, 0.75],
          [1, 0],
        ],
        [[0.75, 0.25]],
      ]);
      expect(groups[0].links[0]).toMatchObject({
        duration: 3000,
        description: "bash call 1, 3.0 s",
      });
    });

    test("overlaps calls that ran at the same time, and runs an unfinished one until now", () => {
      const groups = toolCallLinks(
        [
          { name: "bash", toolCallId: "a", startedAt: 0, endedAt: 2000 },
          { name: "read", toolCallId: "b", startedAt: 1000, endedAt: 3000 },
          { name: "edit", toolCallId: "c", startedAt: 3000 },
        ],
        undefined,
        4000
      );
      expect(places(groups)).toEqual([[[0, 0.5]], [[0.25, 0.5]], [[0.75, 0.25]]]);
      expect(groups[2].links[0].duration).toBe(1000);
    });

    test("falls back to the assistant tool calls in the entries, timed by their results", () => {
      const at = (seconds) => new Date(seconds * 1000).toISOString();
      const entries = [
        { type: "session" },
        { type: "message", message: { role: "user", content: [call("bash", "u")] } },
        {
          ...assistant({ type: "text", text: "hi" }, call("bash", "a"), call("read", "b")),
          timestamp: at(0),
        },
        { type: "message", timestamp: at(1), message: { role: "toolResult", toolCallId: "a" } },
        { type: "message", timestamp: at(3), message: { role: "toolResult", toolCallId: "b" } },
        { ...assistant(call("bash", "c")), timestamp: at(10) },
        { type: "message", timestamp: at(11), message: { role: "toolResult", toolCallId: "c" } },
      ];
      const groups = toolCallLinks(undefined, entries);
      expect(names(groups)).toEqual([
        {
          name: "bash",
          links: [
            { label: "1", anchor: "#tool-a", description: "bash call 1, 1.0 s" },
            { label: "2", anchor: "#tool-c", description: "bash call 2, 1.0 s" },
          ],
        },
        {
          name: "read",
          links: [{ label: "1", anchor: "#tool-b", description: "read call 1, 3.0 s" }],
        },
      ]);
      expect(places(groups)).toEqual([
        [
          [0, 0.25],
          [0.75, 0.25],
        ],
        [[0, 0.75]],
      ]);
    });

    test("prefers timed metadata, and the entries to metadata synced before calls were timed", () => {
      const entries = [{ ...assistant(call("edit", "x")), timestamp: new Date(0).toISOString() }];
      const timed = [{ name: "bash", toolCallId: "a", startedAt: 0, endedAt: 1 }];
      expect(toolCallLinks(timed, entries).map((group) => group.name)).toEqual(["bash"]);
      const untimed = [{ name: "bash", toolCallId: "a" }];
      expect(toolCallLinks(untimed, entries).map((group) => group.name)).toEqual(["edit"]);
      // An encrypted session's entries can't be read: its metadata it is.
      expect(toolCallLinks(untimed, [{ ciphertext: "…" }]).map((group) => group.name)).toEqual([
        "bash",
      ]);
    });

    test("skips calls without a name or id, and is empty without any", () => {
      expect(
        toolCallLinks([{ name: "bash" }, { toolCallId: "a" }, null, { name: "", toolCallId: "b" }])
      ).toEqual([]);
      expect(toolCallLinks(undefined, undefined)).toEqual([]);
    });

    test("counts a tool call once, by its id", () => {
      expect(
        names(
          toolCallLinks([
            { name: "bash", toolCallId: "a" },
            { name: "read", toolCallId: "a" },
          ])
        )
      ).toEqual([
        { name: "bash", links: [{ label: "1", anchor: "#tool-a", description: "bash call 1" }] },
      ]);
    });
  });
});

describe("artifactLinks on Bitbucket", () => {
  const sha = "a".repeat(40);

  test("keeps bitbucket.org links and reads their numbers and SHAs", () => {
    const groups = artifactLinks(
      {
        commits: [
          {
            type: "commit",
            ref: "aaaaaaa",
            repo: "acme/app",
            host: "bitbucket.org",
            url: `https://bitbucket.org/acme/app/commits/${sha}`,
          },
        ],
        prs: [
          {
            ref: "bitbucket.org/acme/app#7",
            url: "https://bitbucket.org/acme/app/pull-requests/7",
          },
        ],
        issues: [{ url: "https://bitbucket.org/acme/app/issues/3" }],
      },
      {
        repo: "chealt/pi",
        events: [
          {
            kind: "commit",
            action: "created",
            ref: "aaaaaaa",
            toolCallId: "c1",
          },
        ],
      }
    );
    expect(groups.map((group) => group.links)).toEqual([
      [
        {
          label: "aaaaaaa",
          href: `https://bitbucket.org/acme/app/commits/${sha}`,
          toolCalls: [{ action: "created", anchor: "#tool-c1" }],
        },
      ],
      [{ label: "#3", href: "https://bitbucket.org/acme/app/issues/3" }],
      [{ label: "#7", href: "https://bitbucket.org/acme/app/pull-requests/7" }],
    ]);
  });

  test("builds bitbucket.org links from an artifact's own repo and host", () => {
    const groups = artifactLinks(
      {
        commits: [{ sha, repo: "acme/app", host: "bitbucket.org" }],
        prs: [{ number: 7, repo: "acme/app", host: "bitbucket.org" }],
      },
      { repo: "chealt/pi" }
    );
    expect(groups.flatMap((group) => group.links.map((link) => link.href))).toEqual([
      `https://bitbucket.org/acme/app/commits/${sha}`,
      "https://bitbucket.org/acme/app/pull-requests/7",
    ]);
  });

  test("builds bitbucket.org links from the session's repo on bitbucket.org", () => {
    const groups = artifactLinks(
      { commits: [sha], issues: ["#3"], prs: [{ number: 7 }] },
      { repo: "acme/app", host: "bitbucket.org" }
    );
    expect(groups.flatMap((group) => group.links.map((link) => link.href))).toEqual([
      `https://bitbucket.org/acme/app/commits/${sha}`,
      "https://bitbucket.org/acme/app/issues/3",
      "https://bitbucket.org/acme/app/pull-requests/7",
    ]);
  });

  test("prefers a pushed Bitbucket commit over its unpushed record", () => {
    const groups = artifactLinks({
      commits: [
        { type: "commit", ref: "aaaaaaa" },
        { type: "commit", ref: "aaaaaaa", url: `https://bitbucket.org/acme/app/commits/${sha}` },
      ],
    });
    expect(groups[0].links).toEqual([
      { label: "aaaaaaa", href: `https://bitbucket.org/acme/app/commits/${sha}` },
    ]);
  });

  test("links nothing on an unknown host", () => {
    const groups = artifactLinks(
      { prs: [{ number: 7 }] },
      { repo: "acme/app", host: "example.com" }
    );
    expect(groups[0].links).toEqual([{ label: "#7" }]);
  });
});

describe("artifactLinks for Jira work items", () => {
  test("labels a work item by its key and links its browse page", () => {
    const groups = artifactLinks(
      {
        issues: [
          { type: "issue", ref: "TEAM-12", url: "https://acme.atlassian.net/browse/TEAM-12" },
          { type: "issue", ref: "TEAM-14" },
        ],
      },
      {
        repo: "chealt/pi",
        events: [{ kind: "issue", action: "created", ref: "TEAM-14", toolCallId: "c1" }],
      }
    );
    expect(groups[0].links).toEqual([
      { label: "TEAM-12", href: "https://acme.atlassian.net/browse/TEAM-12" },
      { label: "TEAM-14", toolCalls: [{ action: "created", anchor: "#tool-c1" }] },
    ]);
  });
});
