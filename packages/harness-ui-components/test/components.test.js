import { afterEach, describe, expect, test, vi } from "vitest";
import { dashboard } from "../index.js";
import Dashboard from "../src/components/Dashboard.astro";
import IssueList from "../src/components/IssueList.astro";
import PullRequestList from "../src/components/PullRequestList.astro";
import IssueSourcesSetup from "../src/components/IssueSourcesSetup.astro";
import ModelPicker from "../src/components/ModelPicker.astro";
import PromptInput from "../src/components/PromptInput.astro";
import SessionArtifacts from "../src/components/SessionArtifacts.astro";
import SessionList from "../src/components/SessionList.astro";
import SideLayout from "../src/components/SideLayout.astro";
import ThinkingPicker from "../src/components/ThinkingPicker.astro";
import ToolCall from "../src/components/ToolCall.astro";
import ToolPicker from "../src/components/ToolPicker.astro";
import ToolsUsed from "../src/components/ToolsUsed.astro";
import Transcript from "../src/components/Transcript.astro";
import { parse as parseHtml } from "./dom.js";
import { render } from "./render.js";

const parse = async (component, props) => parseHtml(await render(component, props));

const visibleStatus = (root) => root.querySelector(".status-label > :not([hidden])").textContent;

afterEach(() => {
  vi.useRealTimers();
});

describe("Astro components", () => {
  test("show an assistant's text as Markdown and a user's as it is", async () => {
    const html = await parse(Transcript, {
      messages: [
        { role: "user", blocks: [{ type: "text", text: "**go**" }] },
        { role: "assistant", blocks: [{ type: "text", text: "**done**" }] },
      ],
    });
    const [user, assistant] = html.querySelectorAll(".messages .text");
    expect(user.textContent).toBe("**go**");
    expect(assistant.querySelector("strong").textContent).toBe("done");
  });

  test("a composer's pickers name themselves", async () => {
    const model = await parse(ModelPicker, { hideLabel: true });
    expect(model.querySelector("option").textContent.trim()).toBe("Default model");
    expect(model.querySelector("label span").className).toBe("visually-hidden");
    const thinking = await parse(ThinkingPicker, { hideLabel: true, levels: ["low"] });
    expect([...thinking.querySelectorAll("option")].map((o) => o.textContent.trim())).toEqual([
      "Default thinking",
      "Thinking: low",
    ]);
  });

  test("escape text", async () => {
    const html = await render(Transcript, {
      messages: [{ role: "user", blocks: [{ type: "text", text: "<b>hi</b>" }] }],
    });
    expect(html).toContain("&lt;b&gt;hi&lt;/b&gt;");
  });

  test("session list shows statuses and the selection", async () => {
    const html = await parse(SessionList, {
      selected: "b",
      sessions: [
        { id: "a", status: "running" },
        { id: "b", title: "Bug fix", status: "interrupted" },
      ],
    });
    const items = html.querySelectorAll("[data-session-list] > li");
    expect(visibleStatus(items[0])).toBe("Running");
    expect(items[1].querySelector("button").getAttribute("aria-current")).toBe("true");
    expect(items[1].querySelector(".title").textContent).toBe("Bug fix");
    expect(html.querySelector(".empty").hidden).toBe(true);
    const empty = await parse(SessionList, { sessions: [] });
    expect(empty.querySelector(".empty").hidden).toBe(false);
  });

  test("issue list links each issue to its tracker and labels its source and state", async () => {
    const html = await parse(IssueList, {
      issues: [
        {
          id: "linear:a",
          source: "linear",
          sourceLabel: "Linear",
          identifier: "ENG-42",
          title: "Fix the build",
          url: "https://linear.app/chealt/issue/ENG-42",
          state: "In Progress",
          stateType: "started",
          assignee: "Ada",
          detail: "Engineering · Harness",
          labels: ["bug"],
        },
      ],
    });
    const item = html.querySelector(".issue-list .item-row");
    expect(item.querySelector(".source").textContent.trim()).toBe("Linear");
    expect(item.querySelector(".identifier").textContent.trim()).toBe("ENG-42");
    expect(item.querySelector("a.title").getAttribute("href")).toBe(
      "https://linear.app/chealt/issue/ENG-42"
    );
    expect(item.querySelector(".state").getAttribute("data-state")).toBe("started");
    expect(item.querySelector(".assignee").textContent).toContain("Ada");
    expect(item.querySelector(".label").textContent.trim()).toBe("bug");
    expect(html.querySelector(".empty").hidden).toBe(true);

    const empty = await parse(IssueList, { issues: [] });
    expect(empty.querySelector(".empty").hidden).toBe(false);
    expect(empty.querySelector(".empty").textContent).toBe("No issues.");
  });

  test("pull request list shows each PR's checks, review state, repo and sessions", async () => {
    const html = await parse(PullRequestList, {
      prs: [
        {
          id: "github:pr:chealt/pi#12",
          identifier: "chealt/pi#12",
          title: "Fix the build",
          url: "https://github.com/chealt/pi/pull/12",
          fromSessions: true,
          source: "github",
          sourceLabel: "GitHub",
          checks: "failing",
          review: "changes_requested",
          waitingOnManualStep: true,
          detail: "chealt/pi",
          sessions: [
            { id: "abcdef123456", status: "done", url: "/sessions/abcdef123456" },
            { id: "x" },
          ],
        },
      ],
    });
    const item = html.querySelector(".pr-list .item-row");
    expect(item.querySelector("a.title").getAttribute("href")).toBe(
      "https://github.com/chealt/pi/pull/12"
    );
    expect(item.querySelector(".pill[data-checks]").textContent.trim()).toBe("Checks failing");
    expect(item.querySelector(".pill[data-review]").textContent.trim()).toBe("Changes requested");
    expect(item.querySelector(".manual")).not.toBeNull();
    expect(item.querySelector(".identifier").textContent.trim()).toBe("chealt/pi#12");
    expect(item.querySelector(".source").textContent.trim()).toBe("GitHub");
    const sessions = [...item.querySelectorAll(".sessions a")];
    expect(sessions.map((link) => link.getAttribute("href"))).toEqual(["/sessions/abcdef123456"]);
    expect(html.querySelector(".empty").hidden).toBe(true);

    const empty = await parse(PullRequestList, { prs: [] });
    expect(empty.querySelector(".empty").hidden).toBe(false);
    expect(empty.querySelector(".empty").textContent.trim()).toBe("No pull requests.");
  });

  test("issue sources setup links to the settings when users save their own trackers", async () => {
    const plain = await parse(IssueSourcesSetup, {});
    expect(plain.querySelector('a[href="/settings#issue-trackers"]')).toBeNull();
    const html = await parse(IssueSourcesSetup, { settingsHref: "/settings#issue-trackers" });
    expect(html.querySelector('a[href="/settings#issue-trackers"]').textContent).toBe(
      "Connect your tracker in Settings"
    );
  });

  test("issue sources setup connects GitHub with a button where it can", async () => {
    const html = await parse(IssueSourcesSetup, {
      connectGithubAction: "/settings#issue-trackers",
    });
    const [github, linear] = html.querySelectorAll(".tracker");
    const form = github.querySelector("form");
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("action")).toBe("/settings#issue-trackers");
    const button = form.querySelector("button");
    expect(button.textContent.trim()).toBe("Connect GitHub");
    expect(button.getAttribute("name")).toBe("intent");
    expect(button.getAttribute("value")).toBe("connect-github");
    expect(github.querySelector("a, details")).toBeNull();
    expect(linear.querySelector("form")).toBeNull();
    expect(linear.querySelector("a")).not.toBeNull();
  });

  test("issue sources setup lists each tracker's variables and links to the docs", async () => {
    const html = await parse(IssueSourcesSetup, {});
    expect(html.querySelector("h2").textContent).toBe("Connect an issue tracker");
    const trackers = [...html.querySelectorAll(".tracker")].map((item) => [
      item.querySelector("h3").textContent,
      item.querySelector("a").getAttribute("href"),
      [...item.querySelectorAll("code")].map((code) => code.textContent),
    ]);
    expect(trackers).toEqual([
      [
        "GitHub",
        "https://harness.chealt.com/docs/issue-sources#github",
        ["GITHUB_TOKEN", "GITHUB_REPOSITORY"],
      ],
      ["Linear", "https://harness.chealt.com/docs/issue-sources#linear", ["LINEAR_API_KEY"]],
      [
        "Jira",
        "https://harness.chealt.com/docs/issue-sources#jira",
        ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"],
      ],
    ]);
    expect(
      [...html.querySelectorAll(".tracker .status")].map((status) => status.textContent.trim())
    ).toEqual(["Not connected", "Not connected", "Not connected"]);
    expect(html.querySelector("p:last-child a").getAttribute("href")).toBe(
      "https://harness.chealt.com/docs/issue-sources"
    );
  });

  test("dashboard shows every section and bucket, with empty states", async () => {
    const html = await parse(Dashboard, {
      model: dashboard({
        issues: [
          {
            id: "github:chealt/pi#1",
            kind: "issue",
            source: "github",
            sourceLabel: "GitHub",
            identifier: "chealt/pi#1",
            title: "Nobody's issue",
            url: "https://github.com/chealt/pi/issues/1",
            stateType: "open",
          },
        ],
      }),
    });
    const headings = [...html.querySelectorAll("h2, h3")].map((heading) => heading.textContent);
    expect(headings).toEqual([
      "Needs attention",
      "Issues",
      "In progress (0)",
      "For your review (0)",
      "Assigned to you (0)",
      "Unassigned (1)",
      "Pull requests",
      "Your PRs with failing checks (0)",
      "Your open PRs (0)",
      "For your review (0)",
      "Waiting for a manual step (0)",
    ]);
    expect(html.textContent).toContain("Nothing needs your attention.");
    expect(html.querySelector("a.title").getAttribute("href")).toBe(
      "https://github.com/chealt/pi/issues/1"
    );
    const empties = [...html.querySelectorAll(".empty:not([hidden])")].map((p) => p.textContent);
    expect(empties).toContain("None of your PRs is failing.");
    expect(empties).not.toContain("No open issues without an assignee.");
  });

  test("dashboard links each attention item and says how long it has been so", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
    const since = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const html = await parse(Dashboard, {
      model: dashboard({
        ci: [
          {
            id: "github:ci:o/a",
            repo: "o/a",
            branch: "main",
            url: "https://github.com/o/a/actions/runs/1",
            detail: "CI",
            updatedAt: since,
            since,
          },
        ],
      }),
    });
    const item = html.querySelector("[aria-labelledby=dashboard-attention] li");
    expect(item.querySelector("a").textContent).toBe("o/a main");
    expect(item.querySelector("a").getAttribute("href")).toBe(
      "https://github.com/o/a/actions/runs/1"
    );
    expect(item.querySelector("time").textContent.trim()).toBe("Failing for 2 hours");
  });

  test("pull request list leaves out checks and reviews there are none of", async () => {
    const html = await parse(PullRequestList, { prs: [{ id: "p", title: "New", url: "/p" }] });
    expect(html.querySelectorAll(".soft-label")).toHaveLength(0);
  });

  test("dashboard shows an empty state in every section and bucket", async () => {
    const html = await parse(Dashboard, { model: dashboard() });
    expect(html.textContent).toContain("Nothing needs your attention.");
    const empties = [...html.querySelectorAll(".empty:not([hidden])")].map((p) => p.textContent);
    expect(empties).toEqual([
      "The harness isn't working on any issue.",
      "No issues wait for your review.",
      "No other issues are assigned to you.",
      "No open issues without an assignee.",
      "None of your PRs is failing.",
      "You have no other open PRs.",
      "No PRs wait for your review.",
      "No PRs wait for a manual step.",
    ]);
  });

  test("dashboard caps issue buckets and links to all, and to the sessions", async () => {
    const issues = Array.from({ length: 3 }, (_, index) => ({
      id: `github:chealt/pi#${index + 1}`,
      kind: "issue",
      source: "github",
      identifier: `chealt/pi#${index + 1}`,
      title: `Issue ${index + 1}`,
      url: `https://github.com/chealt/pi/issues/${index + 1}`,
      stateType: "open",
      updatedAt: `2026-01-0${3 - index}`,
      sessions:
        index === 0
          ? [{ id: "abcdef123456", status: "running", finished: false, url: "/sessions/x" }]
          : [],
    }));
    const html = await parse(Dashboard, {
      model: dashboard({ issues }),
      limit: 1,
      issuesHref: "/issues",
    });
    const unassigned = html.querySelector('[aria-labelledby="dashboard-issues-unassigned"]');
    expect(unassigned.querySelectorAll("a.title")).toHaveLength(1);
    const all = unassigned.querySelector('a[href="/issues?bucket=unassigned"]');
    expect(all.textContent.trim()).toBe("Show all 2 (Unassigned)");
    const inProgress = html.querySelector('[aria-labelledby="dashboard-issues-in-progress"]');
    const session = inProgress.querySelector('[aria-label="Sessions"] a');
    expect(session.getAttribute("href")).toBe("/sessions/x");
    expect(session.textContent.trim()).toBe("Session abcdef12 (running)");
    // Without a limit every issue shows and nothing links to more.
    const full = await parse(Dashboard, { model: dashboard({ issues }) });
    expect(full.querySelectorAll('a[href^="/issues?bucket"]')).toHaveLength(0);
  });

  test("dashboard lists what needs attention, linked", async () => {
    const html = await parse(Dashboard, {
      model: dashboard({
        ci: [{ id: "ci", repo: "chealt/pi", branch: "main", url: "https://ci.example/1" }],
      }),
    });
    const item = html.querySelector("section li");
    expect(item.querySelector(".kind").textContent.trim()).toBe("Failing default branch");
    expect(item.querySelector("a").textContent.trim()).toBe("chealt/pi main");
    expect(item.querySelector("a").getAttribute("href")).toBe("https://ci.example/1");
  });

  test("session artifacts render links by kind, and nothing without any", async () => {
    const html = await parse(SessionArtifacts, {
      repo: "chealt/pi",
      artifacts: {
        commits: [{ type: "commit", ref: "0123456" }],
        prs: ["https://github.com/chealt/pi/pull/5"],
      },
      events: [{ kind: "commit", action: "created", ref: "0123456", toolCallId: "call_1" }],
    });
    const section = html.querySelector(".session-artifacts");
    expect(section.getAttribute("aria-label")).toBe("Artifacts");
    const groups = [...section.querySelectorAll(".group")];
    expect(groups.map((group) => group.dataset.kind)).toEqual(["commits", "prs"]);
    const tool = groups[0].querySelector('a[href="#tool-call_1"]');
    expect(tool.textContent).toBe("created");
    expect(tool.getAttribute("aria-label")).toBe("created 0123456 (tool call)");
    const pr = groups[1].querySelector("a");
    expect(pr.textContent).toBe("#5");
    expect(pr.getAttribute("href")).toBe("https://github.com/chealt/pi/pull/5");
    expect((await render(SessionArtifacts, {})).trim()).toBe("");
  });

  test("tools used link each call to its tool call, and render nothing without any", async () => {
    const html = await parse(ToolsUsed, {
      toolCalls: [
        { name: "bash", toolCallId: "a" },
        { name: "read", toolCallId: "b" },
        { name: "bash", toolCallId: "c" },
      ],
    });
    const section = html.querySelector(".session-tools");
    expect(section.getAttribute("aria-label")).toBe("Tools used");
    const rows = [...section.querySelectorAll(".group")];
    expect(rows.map((row) => row.querySelector(".label").textContent)).toEqual(["bash", "read"]);
    // A bar per call on the session's tool calls, the other tools' leaving gaps.
    expect(
      [...rows[0].querySelectorAll(".call")].map((item) => item.getAttribute("style"))
    ).toEqual([`--start: 0; --length: ${1 / 3};`, `--start: ${2 / 3}; --length: ${1 / 3};`]);
    const links = [...rows[0].querySelectorAll("a.bar")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["#tool-a", "#tool-c"]);
    expect(links[1].getAttribute("aria-label")).toBe("bash call 2");
    expect(links[1].getAttribute("title")).toBe("bash call 2");
    expect((await render(ToolsUsed, {})).trim()).toBe("");
  });

  test("transcript renders text, collapsible thinking and tool calls", async () => {
    const html = await parse(Transcript, {
      streaming: true,
      messages: [
        { role: "user", blocks: [{ type: "text", text: "Hi" }] },
        {
          role: "assistant",
          blocks: [
            { type: "thinking", text: "Hmm" },
            { type: "tool", name: "read", arguments: { path: "a" }, status: "done", result: "ok" },
            { type: "text", text: "Hel" },
          ],
        },
      ],
    });
    const [user, assistant] = html.querySelectorAll(".messages .message");
    expect(user.getAttribute("aria-busy")).toBeNull();
    expect(assistant.getAttribute("aria-busy")).toBe("true");
    const thinking = assistant.querySelector(".thinking");
    expect(thinking.open).toBe(false);
    expect(thinking.querySelector("summary .label").textContent).toBe("Thinking");
    // A preview of the text in the header, hidden from assistive technology.
    const preview = thinking.querySelector("summary .preview");
    expect(preview.textContent).toBe("Hmm");
    expect(preview.getAttribute("aria-hidden")).toBe("true");
    expect(thinking.querySelector(".body").textContent).toBe("Hmm");
    expect(assistant.querySelector("pi-tool-call").dataset.status).toBe("done");
    expect(html.querySelectorAll("pi-transcript > template").length).toBe(6);
  });

  test("side layout puts the aside slot in a labelled panel before the content", async () => {
    const html = parseHtml(
      await render(
        SideLayout,
        { label: "Session information" },
        { default: "<p>log</p>", aside: "<p>info</p>" }
      )
    );
    const aside = html.querySelector(".side-layout .panes > aside");
    expect(aside.getAttribute("aria-label")).toBe("Session information");
    expect(aside.querySelector("details").open).toBe(true);
    expect(aside.querySelector("summary").textContent).toBe("Session information");
    expect(aside.querySelector(".aside").textContent.trim()).toBe("info");
    expect(html.querySelector(".side-layout .panes > .main").textContent.trim()).toBe("log");
    expect(aside.nextElementSibling.classList.contains("main")).toBe(true);
  });

  test("tool call shows pending, result and error", async () => {
    const pending = await parse(ToolCall, { name: "bash", arguments: { cmd: "ls" } });
    expect(pending.querySelector("pi-tool-call").hasAttribute("id")).toBe(false);
    expect(visibleStatus(pending)).toBe("Running");
    expect(pending.querySelector(".output").hidden).toBe(true);
    const done = await parse(ToolCall, { name: "bash", status: "done", result: { ok: true } });
    expect(done.querySelector("[data-kind=result]").textContent).toContain('"ok": true');
    expect(done.querySelector("details").open).toBe(false);
    const failed = await parse(ToolCall, { name: "bash", status: "error", error: "boom" });
    expect(failed.querySelector("details").open).toBe(true);
    expect(failed.querySelector("[data-kind=error]").textContent).toBe("boom");
    expect(failed.querySelector(".output").classList.contains("error")).toBe(true);
  });

  test("tool call header follows the TUI log, with the full result behind it", async () => {
    const long = Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n");
    const html = await parse(ToolCall, {
      id: "toolu_1",
      name: "bash",
      arguments: { command: "ls -la" },
      status: "done",
      result: long,
    });
    expect(visibleStatus(html)).toBe("Done");
    expect(html.querySelector("pi-tool-call").id).toBe("tool-toolu_1");
    expect(html.querySelector(".name").textContent).toBe("bash");
    expect(html.querySelector(".args").textContent).toBe("ls -la");
    expect(html.querySelector(".output").textContent).toBe(long);
    expect(html.querySelector("details").open).toBe(false);
  });

  test("prompt input shows abort only while running", async () => {
    const idle = await parse(PromptInput);
    expect(idle.querySelector("[data-action=abort]").hidden).toBe(true);
    expect(idle.querySelector("pi-prompt-input").hasAttribute("running")).toBe(false);
    const running = await parse(PromptInput, { running: true });
    expect(running.querySelector("pi-prompt-input").hasAttribute("running")).toBe(true);
    expect(running.querySelector("[data-action=abort]").hidden).toBe(false);
    expect(running.querySelector("[type=submit]").disabled).toBe(true);
  });

  test("prompt input can post without JavaScript", async () => {
    const html = await parse(PromptInput, { action: "/sessions/a", running: true });
    const form = html.querySelector("form");
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("action")).toBe("/sessions/a");
    const abort = html.querySelector("[data-action=abort]");
    expect([abort.type, abort.name, abort.value]).toEqual(["submit", "intent", "abort"]);
    expect(html.querySelector(".send").value).toBe("prompt");
  });

  test("session list can link to sessions", async () => {
    const html = await parse(SessionList, {
      sessions: [{ id: "a" }],
      selected: "a",
      basePath: "/s/",
    });
    const link = html.querySelector("[data-session-list] a.item");
    expect(link.getAttribute("href")).toBe("/s/a");
    expect(link.getAttribute("aria-current")).toBe("page");
  });

  test("pickers select the current value", async () => {
    const models = await parse(ModelPicker, {
      value: "a/x",
      models: [
        { id: "a/x", name: "X", provider: "a", available: true },
        { id: "b/y", name: "Y", provider: "b", available: false },
      ],
    });
    expect(models.querySelector("option[selected]").value).toBe("a/x");
    expect(models.querySelector('option[value="b/y"]').disabled).toBe(true);
    const thinking = await parse(ThinkingPicker, { value: "high" });
    expect(thinking.querySelector("option[selected]").value).toBe("high");
    const tools = await parse(ToolPicker, {
      tools: [
        { name: "read", description: "Read a file", default: true },
        { name: "bash", default: false },
      ],
    });
    expect([...tools.querySelectorAll("input[checked]")].map((input) => input.value)).toEqual([
      "read",
    ]);
    const switches = [...tools.querySelectorAll('input[name="tools"]')];
    expect(switches.map((input) => input.getAttribute("role"))).toEqual(["switch", "switch"]);
    expect(switches.every((input) => input.type === "checkbox")).toBe(true);
    expect(switches.every((input) => input.classList.contains("switch"))).toBe(true);
    const rows = tools.querySelectorAll("li");
    expect(rows[0].querySelector(".caption").textContent).toBe("Read a file");
    expect(rows[1].querySelector(".caption")).toBeNull();
    expect(switches.map((input) => input.getAttribute("aria-label"))).toEqual(["read", "bash"]);
    expect(tools.querySelector("[data-tool-count]").parentElement.textContent.trim()).toBe(
      "1 of 2 on"
    );
  });
});
