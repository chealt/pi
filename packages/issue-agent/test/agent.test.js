import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeCompletedParents, runIssueAgent as runIssueAgentFromModule } from "../src/agent.js";
import { createGitHub } from "../src/github.js";
import { markerFor } from "../src/plan.js";

const runIssueAgent = (options) =>
  runIssueAgentFromModule({
    logger: { log: () => {}, warn: () => {}, error: () => {} },
    ...options,
  });

const issue = (overrides = {}) => ({
  number: 7,
  title: "Fix the thing",
  body: "It is broken",
  labels: [],
  url: "https://github.com/chealt/pi/issues/7",
  ...overrides,
});

const createFakeGitHub = () => {
  const calls = {
    comments: [],
    labels: [],
    created: [],
    dispatched: [],
    ensured: [],
    closed: [],
    removed: [],
  };
  return {
    calls,
    closeIssue: async (number, comment) => {
      calls.closed.push({ number, comment });
    },
    removeLabel: async (number, label) => {
      calls.removed.push({ number, label });
    },
    issueStatus: async () => undefined,
    addLabel: async (number, label) => {
      calls.labels.push({ number, label });
    },
    commentIssue: async (number, body) => {
      calls.comments.push({ number, body });
    },
    createSubIssue: async (subtask) => {
      calls.created.push(subtask);
      const number = 100 + calls.created.length;
      return { number, url: `https://github.com/chealt/pi/issues/${number}` };
    },
    dispatchWorkflow: async (number) => {
      calls.dispatched.push(number);
    },
    ensureLabel: async (name) => {
      calls.ensured.push(name);
    },
    findPullRequest: async () => undefined,
    viewIssue: async () => undefined,
  };
};

const createHarness = ({ onPrompt, promptNeverSettles = false }) => {
  const options = [];
  const session = {
    abort: async () => {},
    steer: async () => "queued",
  };
  return {
    options,
    harness: async (harnessOptions) => {
      options.push(harnessOptions);
      let settle;
      const prompt = new Promise((resolve) => {
        settle = resolve;
      });
      session.abort = async () => {
        settle();
      };
      return {
        session,
        sessionId: harnessOptions.sessionId,
        resume: async () => ({ repaired: [], resumed: false }),
        prompt: async (text) => {
          onPrompt?.(text, harnessOptions);
          if (!promptNeverSettles) {
            settle();
          }
          return prompt;
        },
        close: async () => {},
      };
    },
  };
};

const withResultDirectory = async (fn) => {
  const directory = mkdtempSync(join(tmpdir(), "issue-agent-"));
  try {
    return await fn(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

describe("runIssueAgent", () => {
  test("skips an issue labelled artisan without opening a harness", async () => {
    const github = createFakeGitHub();
    const opened = [];
    const result = await runIssueAgent({
      issue: issue({ labels: ["artisan"] }),
      repo: "chealt/pi",
      github,
      openHarness: async (options) => {
        opened.push(options);
      },
    });
    expect(result.action).toBe("skipped");
    expect(opened).toHaveLength(0);
    expect(github.calls.comments).toHaveLength(0);
  });

  test("creates sub-issues from a split plan", async () => {
    await withResultDirectory(async (directory) => {
      const github = createFakeGitHub();
      const harness = createHarness({
        onPrompt: (_prompt, options) => {
          writeFileSync(
            join(directory, "7.plan.json"),
            JSON.stringify({
              decision: "split",
              reason: "too big",
              subtasks: [
                { title: "First part", body: "Do the first part" },
                { title: "Second part", body: "Do the second part" },
              ],
            })
          );
          expect(options.sessionId).toBe("issue-chealt-pi-7");
        },
      });

      const result = await runIssueAgent({
        issue: issue(),
        repo: "chealt/pi",
        resultDirectory: directory,
        github,
        openHarness: harness.harness,
      });

      expect(result.action).toBe("split");
      expect(github.calls.created).toHaveLength(2);
      expect(github.calls.created[0].title).toBe("First part");
      expect(github.calls.created[0].body).toContain("Parent: #7");
      expect(github.calls.created[0].body).toContain(markerFor({ parent: 7, depth: 1 }));
      expect(github.calls.comments[0].body).toContain("Split into 2 sub-issues");
    });
  });

  test("dispatches each sub-issue when the workflow's token cannot trigger itself", async () => {
    await withResultDirectory(async (directory) => {
      const github = createFakeGitHub();
      const harness = createHarness({
        onPrompt: () => {
          writeFileSync(
            join(directory, "7.plan.json"),
            JSON.stringify({
              decision: "split",
              subtasks: [
                { title: "First part", body: "One" },
                { title: "Second part", body: "Two" },
              ],
            })
          );
        },
      });

      await runIssueAgent({
        issue: issue(),
        repo: "chealt/pi",
        resultDirectory: directory,
        github,
        dispatchSubIssues: true,
        openHarness: harness.harness,
      });

      expect(github.calls.dispatched).toEqual([101, 102]);
    });
  });

  test("uses a model: label instead of the default model", async () => {
    await withResultDirectory(async (directory) => {
      const github = createFakeGitHub();
      const harness = createHarness({
        onPrompt: () => {
          writeFileSync(
            join(directory, "7.plan.json"),
            JSON.stringify({
              decision: "split",
              subtasks: [{ title: "Only part", body: "Do it" }],
            })
          );
        },
      });

      await runIssueAgent({
        issue: issue({ labels: ["model:radius/gpt-6.2-sol"] }),
        repo: "chealt/pi",
        resultDirectory: directory,
        github,
        openHarness: harness.harness,
      });

      expect(harness.options[0].modelId).toBe("radius/gpt-6.2-sol");
    });
  });

  test("uses the default model without a model: label", async () => {
    await withResultDirectory(async (directory) => {
      const github = createFakeGitHub();
      const harness = createHarness({
        onPrompt: () => {
          writeFileSync(
            join(directory, "7.plan.json"),
            JSON.stringify({
              decision: "split",
              subtasks: [{ title: "Only part", body: "Do it" }],
            })
          );
        },
      });

      await runIssueAgent({
        issue: issue({ labels: ["bug"] }),
        repo: "chealt/pi",
        resultDirectory: directory,
        github,
        openHarness: harness.harness,
      });

      expect(harness.options[0].modelId).toBeUndefined();
      expect(harness.options[0].thinkingLevel).toBeUndefined();
    });
  });

  test("comments on a delivered pull request", async () => {
    await withResultDirectory(async (directory) => {
      const github = createFakeGitHub();
      const harness = createHarness({
        onPrompt: () => {
          writeFileSync(
            join(directory, "7.result.json"),
            JSON.stringify({
              status: "delivered",
              pr: "https://github.com/chealt/pi/pull/9",
            })
          );
        },
      });

      const result = await runIssueAgent({
        issue: issue(),
        repo: "chealt/pi",
        resultDirectory: directory,
        github,
        openHarness: harness.harness,
      });

      expect(result.action).toBe("delivered");
      expect(github.calls.comments[0].body).toContain("https://github.com/chealt/pi/pull/9");
    });
  });

  test("splits a deliver plan that ran out of time", async () => {
    await withResultDirectory(async (directory) => {
      const github = createFakeGitHub();
      const harness = createHarness({
        promptNeverSettles: true,
        onPrompt: () => {
          writeFileSync(
            join(directory, "7.plan.json"),
            JSON.stringify({
              decision: "deliver",
              subtasks: [{ title: "Remaining work", body: "Finish it" }],
            })
          );
        },
      });

      const result = await runIssueAgent({
        issue: issue(),
        repo: "chealt/pi",
        resultDirectory: directory,
        budgetMs: 30,
        warningMs: 10,
        github,
        openHarness: harness.harness,
      });

      expect(result.action).toBe("split");
      expect(github.calls.created[0].title).toBe("Remaining work");
    });
  });

  test("blocks an issue at the maximum split depth", async () => {
    const github = createFakeGitHub();
    const opened = [];
    const result = await runIssueAgent({
      issue: issue({
        body: markerFor({ parent: 1, depth: 3 }),
      }),
      repo: "chealt/pi",
      maxDepth: 3,
      github,
      openHarness: async (options) => {
        opened.push(options);
      },
    });

    expect(result.action).toBe("blocked");
    expect(opened).toHaveLength(0);
    expect(github.calls.labels[0].label).toBe("agent:blocked");
  });

  test("retries a blocked issue after its blocked label is removed", async () => {
    await withResultDirectory(async (directory) => {
      writeFileSync(
        join(directory, "7.result.json"),
        JSON.stringify({ status: "blocked", reason: "the agent failed" })
      );
      writeFileSync(
        join(directory, "7.plan.json"),
        JSON.stringify({ decision: "deliver", subtasks: [] })
      );
      const github = createFakeGitHub();
      const harness = createHarness({
        onPrompt: () => {
          writeFileSync(
            join(directory, "7.plan.json"),
            JSON.stringify({
              decision: "split",
              subtasks: [{ title: "Retry work", body: "Try again" }],
            })
          );
        },
      });

      const result = await runIssueAgent({
        issue: issue({ labels: [] }),
        repo: "chealt/pi",
        resultDirectory: directory,
        github,
        openHarness: harness.harness,
      });

      expect(result.action).toBe("split");
      expect(harness.options).toHaveLength(1);
      expect(github.calls.created[0].title).toBe("Retry work");
    });
  });

  test("does not rerun a blocked issue while its blocked label remains", async () => {
    await withResultDirectory(async (directory) => {
      writeFileSync(
        join(directory, "7.result.json"),
        JSON.stringify({ status: "blocked", reason: "the agent failed" })
      );
      const github = createFakeGitHub();
      const opened = [];
      const result = await runIssueAgent({
        issue: issue({ labels: ["agent:blocked"] }),
        repo: "chealt/pi",
        resultDirectory: directory,
        github,
        openHarness: async (options) => {
          opened.push(options);
        },
      });

      expect(result.action).toBe("blocked");
      expect(opened).toHaveLength(0);
    });
  });

  test("does not run again when the restored result is delivered", async () => {
    await withResultDirectory(async (directory) => {
      writeFileSync(
        join(directory, "7.result.json"),
        JSON.stringify({ status: "delivered", pr: "https://github.com/chealt/pi/pull/9" })
      );
      const github = createFakeGitHub();
      const opened = [];
      const result = await runIssueAgent({
        issue: issue(),
        repo: "chealt/pi",
        resultDirectory: directory,
        github,
        openHarness: async (options) => {
          opened.push(options);
        },
      });

      expect(result.action).toBe("delivered");
      expect(opened).toHaveLength(0);
    });
  });

  test("skips a closed issue", async () => {
    await withResultDirectory(async (directory) => {
      const opened = [];
      const result = await runIssueAgent({
        issue: issue({ state: "closed" }),
        repo: "chealt/pi",
        resultDirectory: directory,
        github: createFakeGitHub(),
        openHarness: async (options) => {
          opened.push(options);
        },
      });

      expect(result.action).toBe("skipped");
      expect(opened).toHaveLength(0);
    });
  });

  test("closes an issue that is already done instead of blocking it", async () => {
    await withResultDirectory(async (directory) => {
      const github = createFakeGitHub();
      const harness = createHarness({
        onPrompt: () => {
          writeFileSync(
            join(directory, "7.result.json"),
            JSON.stringify({
              status: "done",
              reason: "PR #5 already did it",
              pr: "https://github.com/chealt/pi/pull/5",
            })
          );
        },
      });

      const result = await runIssueAgent({
        issue: issue({ labels: ["agent:blocked"] }),
        repo: "chealt/pi",
        resultDirectory: directory,
        github,
        openHarness: harness.harness,
      });

      expect(result.action).toBe("done");
      expect(github.calls.closed).toHaveLength(1);
      expect(github.calls.closed[0].comment).toContain("https://github.com/chealt/pi/pull/5");
      expect(github.calls.removed).toEqual([{ number: 7, label: "agent:blocked" }]);
      expect(github.calls.labels).toHaveLength(0);
    });
  });

  test("removes the blocked label when it delivers", async () => {
    await withResultDirectory(async (directory) => {
      writeFileSync(
        join(directory, "7.result.json"),
        JSON.stringify({ status: "delivered", pr: "https://github.com/chealt/pi/pull/9" })
      );
      const github = createFakeGitHub();
      await runIssueAgent({
        issue: issue({ labels: ["agent:blocked"] }),
        repo: "chealt/pi",
        resultDirectory: directory,
        github,
        openHarness: async () => {},
      });

      expect(github.calls.removed).toEqual([{ number: 7, label: "agent:blocked" }]);
    });
  });
});

describe("closeCompletedParents", () => {
  const AUTHOR = "agent-bot";
  const status = (number, overrides = {}) => ({
    number,
    state: "closed",
    stateReason: "completed",
    body: "",
    labels: [],
    comments: [],
    ...overrides,
  });
  const splitComment = (numbers, author = AUTHOR) => ({
    author,
    body: `Split into ${numbers.length} sub-issues:\n\n${numbers
      .map((number) => `- https://github.com/chealt/pi/issues/${number} — task`)
      .join("\n")}`,
  });

  const githubWith = (issues) => {
    const github = createFakeGitHub();
    github.issueStatus = async (number) => issues[number];
    return github;
  };

  const githubFromApi = (issues, calls) =>
    createGitHub({
      repo: "chealt/pi",
      run: async (args) => {
        if (args[0] === "issue" && args[1] === "view") {
          return JSON.stringify({
            ...issues[Number(args[2])],
            comments: (issues[Number(args[2])].comments ?? []).map((comment) => ({
              author: { login: comment.author },
              body: comment.body,
            })),
          });
        }
        if (args[0] === "issue" && args[1] === "close") {
          calls.closed.push(Number(args[2]));
        }
        return "";
      },
    });

  test("closes every parent whose sub-issues are all delivered", async () => {
    const github = githubWith({
      1: status(1, { state: "open", stateReason: "", comments: [splitComment([2, 3])] }),
      2: status(2, { body: markerFor({ parent: 1, depth: 1 }) }),
      3: status(3, {
        state: "open",
        stateReason: "",
        labels: ["agent:blocked"],
        body: markerFor({ parent: 1, depth: 1 }),
        comments: [splitComment([4])],
      }),
      4: status(4, { body: markerFor({ parent: 3, depth: 2 }) }),
    });

    const notYet = await closeCompletedParents({ github, issueNumber: 2, author: AUTHOR });
    expect(notYet.closed).toEqual([]);

    const result = await closeCompletedParents({ github, issueNumber: 4, author: AUTHOR });
    // #3 closes; #1 still sees the fake's stale open #3, but the walk
    // carries #3 as closed.
    expect(result.closed).toEqual([3, 1]);
    expect(github.calls.removed).toEqual([{ number: 3, label: "agent:blocked" }]);
  });

  test("leaves a parent open when a sub-issue was closed as not planned", async () => {
    const github = githubWith({
      1: status(1, { state: "open", stateReason: "", comments: [splitComment([2, 3])] }),
      2: status(2, { body: markerFor({ parent: 1, depth: 1 }) }),
      3: status(3, { stateReason: "not_planned", body: markerFor({ parent: 1, depth: 1 }) }),
    });

    const result = await closeCompletedParents({ github, issueNumber: 2, author: AUTHOR });
    expect(result.closed).toEqual([]);
  });

  test("ignores split comments from other accounts", async () => {
    const calls = { closed: [] };
    const github = githubFromApi(
      {
        1: status(1, {
          state: "open",
          stateReason: "",
          comments: [splitComment([2], "attacker")],
        }),
        2: status(2, { body: markerFor({ parent: 1, depth: 1 }) }),
      },
      calls
    );

    const result = await closeCompletedParents({ github, issueNumber: 2, author: AUTHOR });
    expect(result.closed).toEqual([]);
    expect(calls.closed).toEqual([]);
  });

  test("ignores forged child markers that are not in the agent's split comment", async () => {
    const calls = { closed: [] };
    const github = githubFromApi(
      {
        1: status(1, { state: "open", stateReason: "", comments: [splitComment([3])] }),
        2: status(2, { body: markerFor({ parent: 1, depth: 1 }) }),
        3: status(3, { body: markerFor({ parent: 1, depth: 1 }) }),
      },
      calls
    );

    const result = await closeCompletedParents({ github, issueNumber: 2, author: AUTHOR });
    expect(result.closed).toEqual([]);
    expect(calls.closed).toEqual([]);
  });
});
