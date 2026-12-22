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
