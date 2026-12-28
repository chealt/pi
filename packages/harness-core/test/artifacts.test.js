import { describe, expect, test } from "bun:test";
import { detectArtifactEvents, detectArtifacts } from "../src/artifacts.js";

let nextId = 0;
const bash = (command, output) => {
  const id = `call-${nextId++}`;
  return [
    {
      role: "assistant",
      content: [{ type: "toolCall", id, name: "bash", arguments: { command } }],
    },
    {
      role: "toolResult",
      toolCallId: id,
      toolName: "bash",
      content: [{ type: "text", text: output }],
    },
  ];
};

const COMMIT_OUTPUT = `[agent/issue-299 1a2b3c4] feat(harness-core): detect session artifacts
 2 files changed, 120 insertions(+)
 create mode 100644 packages/harness-core/src/artifacts.js`;

const PUSH_OUTPUT = `remote:
remote: Create a pull request for 'agent/issue-299' on GitHub by visiting:
remote:      https://github.com/chealt/pi/pull/new/agent/issue-299
remote:
To github.com:chealt/pi.git
 * [new branch]      agent/issue-299 -> agent/issue-299`;

// What `git rev-parse` would print for the abbreviated SHAs below.
const full = (sha) => sha.padEnd(40, "0");
const resolveCommit = full;

describe("detectArtifacts", () => {
  test("detects a commit and takes its repository from a later push", () => {
    const messages = [
      ...bash('git add -A && git commit -m "feat: x"', COMMIT_OUTPUT),
      ...bash("git push -u origin HEAD", PUSH_OUTPUT),
    ];
    expect(detectArtifacts(messages, { resolveCommit })).toEqual([
      {
        type: "commit",
        ref: "1a2b3c4",
        branch: "agent/issue-299",
        repo: "chealt/pi",
        url: `https://github.com/chealt/pi/commit/${full("1a2b3c4")}`,
      },
    ]);
  });

  test("detects a commit and push in one command, over https", () => {
    const output = `[main (root-commit) abcdef0] init
To https://github.com/o/r.git
   1111111..abcdef0  main -> main`;
    expect(
      detectArtifacts(bash("git commit -m init && git push", output), { resolveCommit })
    ).toEqual([
      {
        type: "commit",
        ref: "abcdef0",
        branch: "main",
        repo: "o/r",
        url: `https://github.com/o/r/commit/${full("abcdef0")}`,
      },
    ]);
  });

  test("leaves the repository out of a commit amended before the push", () => {
    const amended = `[agent/issue-299 9f8e7d6] feat(harness-core): detect session artifacts`;
    const messages = [
      ...bash('git commit -m "feat: x"', COMMIT_OUTPUT),
      ...bash("git commit --amend --no-edit", amended),
      ...bash("git push -u origin HEAD", PUSH_OUTPUT),
    ];
    expect(detectArtifacts(messages, { resolveCommit })).toEqual([
      { type: "commit", ref: "1a2b3c4", branch: "agent/issue-299" },
      {
        type: "commit",
        ref: "9f8e7d6",
        branch: "agent/issue-299",
        repo: "chealt/pi",
        url: `https://github.com/chealt/pi/commit/${full("9f8e7d6")}`,
      },
    ]);
  });

  test("leaves the repository out of a commit amended in the push command", () => {
    const amended = `[agent/issue-299 9f8e7d6] feat(harness-core): detect session artifacts`;
    const messages = [
      ...bash('git commit -m "feat: x"', COMMIT_OUTPUT),
      ...bash(
        "git commit --amend --no-edit && git push -u origin HEAD",
        `${amended}\n${PUSH_OUTPUT}`
      ),
    ];
    expect(detectArtifacts(messages, { resolveCommit })).toEqual([
      { type: "commit", ref: "1a2b3c4", branch: "agent/issue-299" },
      {
        type: "commit",
        ref: "9f8e7d6",
        branch: "agent/issue-299",
        repo: "chealt/pi",
        url: `https://github.com/chealt/pi/commit/${full("9f8e7d6")}`,
      },
    ]);
  });

  test("leaves the repository out of a commit rebased before the push", () => {
    const messages = [
      ...bash('git commit -m "feat: x"', COMMIT_OUTPUT),
      ...bash(
        "git rebase origin/main",
        "Successfully rebased and updated refs/heads/agent/issue-299."
      ),
      ...bash("git push -u origin HEAD", PUSH_OUTPUT),
    ];
    expect(detectArtifacts(messages, { resolveCommit })).toEqual([
      { type: "commit", ref: "1a2b3c4", branch: "agent/issue-299" },
    ]);
  });

  test("leaves the repository out of a commit rebased in the push command", () => {
    const messages = [
      ...bash('git commit -m "feat: x"', COMMIT_OUTPUT),
      ...bash(
        "git rebase origin/main && git push -u origin HEAD",
        `Successfully rebased and updated refs/heads/agent/issue-299.\n${PUSH_OUTPUT}`
      ),
    ];
    expect(detectArtifacts(messages, { resolveCommit })).toEqual([
      { type: "commit", ref: "1a2b3c4", branch: "agent/issue-299" },
    ]);
  });

  test("keeps the repository of a commit pushed before a rebase", () => {
    const messages = [
      ...bash('git commit -m "feat: x"', COMMIT_OUTPUT),
      ...bash("git push -u origin HEAD", PUSH_OUTPUT),
      ...bash(
        "git rebase origin/main",
        "Successfully rebased and updated refs/heads/agent/issue-299."
      ),
    ];
    expect(detectArtifacts(messages, { resolveCommit })[0].url).toBe(
      `https://github.com/chealt/pi/commit/${full("1a2b3c4")}`
    );
  });

  test("links a pushed commit only by its full SHA", () => {
    const messages = [
      ...bash('git commit -m "feat: x"', COMMIT_OUTPUT),
      ...bash("git push -u origin HEAD", PUSH_OUTPUT),
    ];
    expect(detectArtifacts(messages)[0]).toEqual({
      type: "commit",
      ref: "1a2b3c4",
      branch: "agent/issue-299",
    });
    expect(detectArtifacts(messages, { resolveCommit: () => undefined })[0].url).toBeUndefined();
  });

  test("leaves the repository out of unpushed commits", () => {
    expect(detectArtifacts(bash("git commit -m x", COMMIT_OUTPUT))).toEqual([
      { type: "commit", ref: "1a2b3c4", branch: "agent/issue-299" },
    ]);
  });

  test("detects a commit on a detached HEAD without a branch", () => {
    expect(detectArtifacts(bash("git commit -m x", "[detached HEAD abc1234] x"))).toEqual([
      { type: "commit", ref: "abc1234" },
    ]);
  });

  test("detects a commit in a multi-line command", () => {
    expect(detectArtifacts(bash('git add -A\ngit commit -m "feat: x"', COMMIT_OUTPUT))).toEqual([
      { type: "commit", ref: "1a2b3c4", branch: "agent/issue-299" },
    ]);
  });

  test("does not use a push that came before the commit", () => {
    const messages = [
      ...bash("git push", PUSH_OUTPUT),
      ...bash('git commit -m "feat: x"', COMMIT_OUTPUT),
    ];
    expect(detectArtifacts(messages)).toEqual([
      { type: "commit", ref: "1a2b3c4", branch: "agent/issue-299" },
    ]);
  });

  test("detects created pull requests and issues", () => {
    const messages = [
      ...bash(
        "gh pr create --fill",
        "Creating pull request\nhttps://github.com/chealt/pi/pull/320\n"
      ),
      ...bash("gh issue create -t x -b y", "https://github.com/chealt/pi/issues/321\n"),
    ];
    expect(detectArtifacts(messages)).toEqual([
      { type: "pr", ref: "chealt/pi#320", url: "https://github.com/chealt/pi/pull/320" },
      { type: "issue", ref: "chealt/pi#321", url: "https://github.com/chealt/pi/issues/321" },
    ]);
  });

  test("returns artifacts in the order they were produced", () => {
    const messages = [
      ...bash("gh issue create -t x -b y", "https://github.com/o/r/issues/1\n"),
      ...bash('git commit -m "feat: x"', COMMIT_OUTPUT),
      ...bash("gh pr create --fill", "https://github.com/o/r/pull/2\n"),
    ];
    expect(detectArtifacts(messages)).toEqual([
      { type: "issue", ref: "o/r#1", url: "https://github.com/o/r/issues/1" },
      { type: "commit", ref: "1a2b3c4", branch: "agent/issue-299" },
      { type: "pr", ref: "o/r#2", url: "https://github.com/o/r/pull/2" },
    ]);
  });

  test("ignores commands that only read issues, PRs or commits", () => {
    const messages = [
      ...bash("gh issue list", "https://github.com/chealt/pi/issues/1"),
      ...bash("gh pr view 2", "https://github.com/chealt/pi/pull/2"),
      ...bash("git log --oneline", "[x 1234567] not a commit run"),
      ...bash("git push", PUSH_OUTPUT),
    ];
    expect(detectArtifacts(messages)).toEqual([]);
  });

  test("deduplicates and ignores failed calls without results", () => {
    const messages = [
      ...bash("gh pr create", "https://github.com/o/r/pull/5"),
      ...bash("gh pr create", "a pull request already exists: https://github.com/o/r/pull/5"),
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "lost", name: "bash", arguments: { command: "gh pr create" } },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "other",
        content: [{ type: "text", text: "https://github.com/o/r/pull/6" }],
      },
    ];
    expect(detectArtifacts(messages)).toEqual([
      { type: "pr", ref: "o/r#5", url: "https://github.com/o/r/pull/5" },
    ]);
  });

  test("accepts session entries", () => {
    const entries = bash("gh issue create", "https://github.com/o/r/issues/9").map(
      (message, index) => ({
        type: "message",
        id: String(index),
        message,
      })
    );
    expect(detectArtifacts(entries)).toEqual([
      { type: "issue", ref: "o/r#9", url: "https://github.com/o/r/issues/9" },
    ]);
  });
});

describe("links in printed code", () => {
  test("ignores quoted links next to the created pull request", () => {
    const messages = bash(
      "cat test/seed.js; gh pr create --fill",
      `const prUrl = "https://github.com/chealt/pi/pull/325";
https://github.com/chealt/pi/pull/602`
    );
    expect(detectArtifacts(messages).map(({ ref }) => ref)).toEqual(["chealt/pi#602"]);
    expect(detectArtifactEvents(messages).map(({ ref }) => ref)).toEqual(["chealt/pi#602"]);
  });
});

describe("detectArtifactEvents", () => {
  const strip = (events) =>
    events.map(({ toolCallId, timestamp: _timestamp, ...event }) => ({
      ...event,
      call: toolCallId,
    }));

  test("ties commits, pushes and PR creation to their tool calls", () => {
    nextId = 0;
    const messages = [
      ...bash('git commit -m "feat: x"', COMMIT_OUTPUT),
      ...bash("git push -u origin HEAD", PUSH_OUTPUT),
      ...bash("gh pr create --fill", "https://github.com/chealt/pi/pull/42\n"),
    ];
    expect(strip(detectArtifactEvents(messages))).toEqual([
      {
        kind: "commit",
        action: "created",
        ref: "1a2b3c4",
        branch: "agent/issue-299",
        call: "call-0",
      },
      {
        kind: "branch",
        action: "pushed",
        ref: "agent/issue-299",
        repo: "chealt/pi",
        url: "https://github.com/chealt/pi/tree/agent/issue-299",
        call: "call-1",
      },
      {
        kind: "pr",
        action: "created",
        ref: "chealt/pi#42",
        url: "https://github.com/chealt/pi/pull/42",
        repo: "chealt/pi",
        call: "call-2",
      },
    ]);
  });

  test("detects rebases and force pushes", () => {
    nextId = 0;
    const messages = [
      ...bash(
        "git rebase origin/main",
        "Successfully rebased and updated refs/heads/agent/issue-350."
      ),
      ...bash(
        "git push --force-with-lease",
        "To github.com:chealt/pi.git\n + 1111111...2222222 agent/issue-350 -> agent/issue-350 (forced update)"
      ),
    ];
    expect(
      strip(detectArtifactEvents(messages)).map((event) => [
        event.kind,
        event.action,
        event.ref,
        event.call,
      ])
    ).toEqual([
      ["branch", "rebased", "agent/issue-350", "call-0"],
      ["branch", "force-pushed", "agent/issue-350", "call-1"],
    ]);
  });

  test("detects merging, closing and commenting on PRs and issues", () => {
    nextId = 0;
    const messages = [
      ...bash(
        "gh pr merge 42 --squash",
        "✓ Squashed and merged pull request chealt/pi#42 (feat: x)"
      ),
      ...bash("gh issue close 7 -R chealt/pi", "✓ Closed issue #7 (bug)"),
      ...bash("gh pr comment 42 -b done", "https://github.com/chealt/pi/pull/42#issuecomment-123"),
      ...bash("gh pr view 42", "✓ Merged pull request chealt/pi#42"),
    ];
    expect(strip(detectArtifactEvents(messages))).toEqual([
      {
        kind: "pr",
        action: "merged",
        ref: "chealt/pi#42",
        url: "https://github.com/chealt/pi/pull/42",
        repo: "chealt/pi",
        call: "call-0",
      },
      {
        kind: "issue",
        action: "closed",
        ref: "chealt/pi#7",
        url: "https://github.com/chealt/pi/issues/7",
        repo: "chealt/pi",
        call: "call-1",
      },
      {
        kind: "pr",
        action: "commented",
        ref: "chealt/pi#42",
        url: "https://github.com/chealt/pi/pull/42#issuecomment-123",
        repo: "chealt/pi",
        call: "call-2",
      },
    ]);
  });

  test("takes the time from the tool result entry", () => {
    const entries = bash("gh issue create", "https://github.com/o/r/issues/9").map(
      (message, index) => ({
        type: "message",
        id: String(index),
        timestamp: "2026-12-21T10:00:00.000Z",
        message,
      })
    );
    const [event] = detectArtifactEvents(entries);
    expect(event).toMatchObject({
      kind: "issue",
      action: "created",
      timestamp: "2026-12-21T10:00:00.000Z",
    });
    expect(event.toolCallId).toStartWith("call-");
  });
});

describe("Bitbucket", () => {
  const BB_PUSH = (remote) => `remote:
remote: Create pull request for agent/x:
remote:   https://bitbucket.org/acme/app/pull-requests/new?source=agent/x&t=1
remote:
To ${remote}
 * [new branch]      agent/x -> agent/x`;
  const BB_COMMIT = "[agent/x 5e6f7a8] feat: y\n 1 file changed";
  const CURL =
    "curl -s -X POST -u me:$TOKEN https://api.bitbucket.org/2.0/repositories/acme/app/pullrequests -H 'Content-Type: application/json' -d '{\"title\":\"y\"}'";
  const PR_JSON = `{"id": 7, "links": {"html": {"href": "https://bitbucket.org/acme/app/pull-requests/7"}, "self": {"href": "https://api.bitbucket.org/2.0/repositories/acme/app/pullrequests/7"}}}`;

  test.each([
    "https://bitbucket.org/acme/app.git",
    "https://me@bitbucket.org/acme/app.git",
    "bitbucket.org:acme/app.git",
    "git@bitbucket.org:acme/app.git",
    "ssh://git@bitbucket.org/acme/app.git",
  ])("links a commit pushed to %s to bitbucket.org", (remote) => {
    const messages = [
      ...bash('git commit -m "feat: y"', BB_COMMIT),
      ...bash("git push -u origin HEAD", BB_PUSH(remote)),
    ];
    expect(detectArtifacts(messages, { resolveCommit })).toEqual([
      {
        type: "commit",
        ref: "5e6f7a8",
        branch: "agent/x",
        repo: "acme/app",
        host: "bitbucket.org",
        url: `https://bitbucket.org/acme/app/commits/${full("5e6f7a8")}`,
      },
    ]);
  });

  test("detects pull requests and issues created through the API", () => {
    const messages = [
      ...bash(CURL, PR_JSON),
      ...bash(
        "curl -X POST https://api.bitbucket.org/2.0/repositories/acme/app/issues --data @issue.json",
        '{"links": {"html": {"href": "https://bitbucket.org/acme/app/issues/3"}}}'
      ),
      // Reading a pull request doesn't produce it.
      ...bash(
        "curl https://api.bitbucket.org/2.0/repositories/acme/app/pullrequests/8",
        PR_JSON.replaceAll("7", "8")
      ),
    ];
    expect(detectArtifacts(messages)).toEqual([
      {
        type: "pr",
        ref: "bitbucket.org/acme/app#7",
        url: "https://bitbucket.org/acme/app/pull-requests/7",
        repo: "acme/app",
        host: "bitbucket.org",
      },
      {
        type: "issue",
        ref: "bitbucket.org/acme/app#3",
        url: "https://bitbucket.org/acme/app/issues/3",
        repo: "acme/app",
        host: "bitbucket.org",
      },
    ]);
  });

  test("ties pushes and pull requests to their tool calls with bitbucket.org links", () => {
    nextId = 0;
    const messages = [
      ...bash("git push -u origin HEAD", BB_PUSH("git@bitbucket.org:acme/app.git")),
      ...bash(CURL, PR_JSON),
    ];
    expect(detectArtifactEvents(messages).map(({ timestamp: _t, ...event }) => event)).toEqual([
      {
        kind: "branch",
        action: "pushed",
        ref: "agent/x",
        repo: "acme/app",
        host: "bitbucket.org",
        url: "https://bitbucket.org/acme/app/branch/agent/x",
        toolCallId: "call-0",
      },
      {
        kind: "pr",
        action: "created",
        ref: "bitbucket.org/acme/app#7",
        url: "https://bitbucket.org/acme/app/pull-requests/7",
        repo: "acme/app",
        host: "bitbucket.org",
        toolCallId: "call-1",
      },
    ]);
  });
});

describe("Atlassian CLIs", () => {
  test("detects a Bitbucket PR created with twg", () => {
    const messages = bash(
      'twg bb prs create --title "feat: y" --source agent/x --repo acme/app',
      "Pull request created.\n\n  #7 feat: y\n  https://bitbucket.org/acme/app/pull-requests/7\n"
    );
    expect(detectArtifacts(messages)).toEqual([
      {
        type: "pr",
        ref: "bitbucket.org/acme/app#7",
        url: "https://bitbucket.org/acme/app/pull-requests/7",
        repo: "acme/app",
        host: "bitbucket.org",
      },
    ]);
  });

  test("links a Jira work item created with twg through its REST self URL", () => {
    const messages = bash(
      "twg jira workitem create --space TEAM --type Task --summary x --parent TEAM-1 -o json",
      '{"data":{"success":true,"issue":{"id":"10002","key":"TEAM-12","self":"https://acme.atlassian.net/rest/api/3/issue/10002"}}}'
    );
    expect(detectArtifacts(messages)).toEqual([
      {
        type: "issue",
        ref: "TEAM-12",
        url: "https://acme.atlassian.net/browse/TEAM-12",
        host: "acme.atlassian.net",
      },
    ]);
  });

  test("links a Jira work item created with acli through its browse URL", () => {
    nextId = 0;
    const messages = bash(
      'acli jira workitem create --summary "New Task" --project TEAM --type Task',
      "✓ Work item TEAM-13 created: https://acme.atlassian.net/browse/TEAM-13"
    );
    expect(detectArtifactEvents(messages).map(({ timestamp: _t, ...event }) => event)).toEqual([
      {
        kind: "issue",
        action: "created",
        ref: "TEAM-13",
        url: "https://acme.atlassian.net/browse/TEAM-13",
        host: "acme.atlassian.net",
        toolCallId: "call-0",
      },
    ]);
  });

  test("keeps a Jira key without a link when the site is unknown", () => {
    const messages = [
      ...bash(
        "acli jira workitem create --summary x --project TEAM --type Task",
        "Work item TEAM-14 created"
      ),
      // Viewing a work item doesn't create it.
      ...bash("acli jira workitem view TEAM-15", "TEAM-15 x"),
      // OAuth self URLs go through api.atlassian.com, which has no pages.
      ...bash(
        "twg jira workitem create --space TEAM --type Task --summary y",
        "key: TEAM-16\nself: https://api.atlassian.com/ex/jira/abc/rest/api/3/issue/1"
      ),
    ];
    expect(detectArtifacts(messages)).toEqual([
      { type: "issue", ref: "TEAM-14" },
      { type: "issue", ref: "TEAM-16" },
    ]);
  });
});

test("detects Jira work items cloned with acli, not the originals", () => {
  const messages = bash(
    'acli jira workitem clone --key "TEAM-1,TEAM-2" --to-project TEAM --yes --json',
    '[{"key":"TEAM-20","self":"https://acme.atlassian.net/rest/api/3/issue/10020"},{"key":"TEAM-21","self":"https://acme.atlassian.net/rest/api/3/issue/10021"}]'
  );
  expect(detectArtifacts(messages).map((artifact) => artifact.url)).toEqual([
    "https://acme.atlassian.net/browse/TEAM-20",
    "https://acme.atlassian.net/browse/TEAM-21",
  ]);
});

describe("twg and acli actions", () => {
  const events = (...runs) => {
    nextId = 0;
    return detectArtifactEvents(runs.flat()).map(
      ({ timestamp: _t, toolCallId: _c, ...event }) => event
    );
  };

  test("detects merging, declining and commenting on Bitbucket PRs", () => {
    expect(
      events(
        bash("twg bb prs merge --pull-request 7 --repo acme/app", "Pull request merged."),
        bash("twg bb pull-requests decline 8 --workspace acme --repo app", "Declined."),
        bash(
          'twg bitbucket prs comment create --pull-request https://bitbucket.org/acme/app/pull-requests/9 --text "LGTM"',
          "Comment created."
        ),
        bash("twg bb prs merge --pull-request 10", "error: PR is not mergeable")
      )
    ).toEqual([
      {
        kind: "pr",
        action: "merged",
        ref: "bitbucket.org/acme/app#7",
        url: "https://bitbucket.org/acme/app/pull-requests/7",
        repo: "acme/app",
        host: "bitbucket.org",
      },
      {
        kind: "pr",
        action: "closed",
        ref: "bitbucket.org/acme/app#8",
        url: "https://bitbucket.org/acme/app/pull-requests/8",
        repo: "acme/app",
        host: "bitbucket.org",
      },
      {
        kind: "pr",
        action: "commented",
        ref: "bitbucket.org/acme/app#9",
        url: "https://bitbucket.org/acme/app/pull-requests/9",
        repo: "acme/app",
        host: "bitbucket.org",
      },
    ]);
  });

  test("detects comments on Jira work items and JSM requests", () => {
    expect(
      events(
        bash(
          "twg jira workitem comment create --issue-id TEAM-12 --body 'Done' --site acme",
          '{"self":"https://acme.atlassian.net/rest/api/3/issue/10002/comment/1"}'
        ),
        bash('acli jira workitem comment create --key "TEAM-13" --body "x"', "Comment added"),
        bash(
          'twg jsm request create --service-desk AJ --summary "Need access"',
          '{"issueKey":"AJ-4","_links":{"jiraRest":"https://acme.atlassian.net/rest/api/2/issue/10004"}}'
        )
      )
    ).toEqual([
      {
        kind: "issue",
        action: "commented",
        ref: "TEAM-12",
        url: "https://acme.atlassian.net/browse/TEAM-12",
        host: "acme.atlassian.net",
      },
      { kind: "issue", action: "commented", ref: "TEAM-13" },
      {
        kind: "issue",
        action: "created",
        ref: "AJ-4",
        url: "https://acme.atlassian.net/browse/AJ-4",
        host: "acme.atlassian.net",
      },
    ]);
  });
});
