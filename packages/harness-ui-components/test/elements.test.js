import { afterEach, describe, expect, test, vi } from "vitest";
import "./dom.js";
import PromptInput from "../src/components/PromptInput.astro";
import SessionList from "../src/components/SessionList.astro";
import ToolPicker from "../src/components/ToolPicker.astro";
import Transcript from "../src/components/Transcript.astro";
import { render } from "./render.js";

await import("../src/elements/index.js");

/** Puts server-rendered HTML in the page and returns the custom element. */
const mount = async (component, props, tag) => {
  document.body.innerHTML = await render(component, props);
  return document.querySelector(tag);
};

const visibleStatus = (root) => root.querySelector(".status-label > :not([hidden])").textContent;

afterEach(() => {
  vi.useRealTimers();
});

describe("custom elements", () => {
  test("enhance the server markup without replacing it", async () => {
    const element = await mount(SessionList, { sessions: [{ id: "a" }] }, "pi-session-list");
    const button = element.querySelector("button");
    expect(element.constructor.name).toBe("PiSessionList");
    const selected = [];
    element.addEventListener("pi-select-session", (event) => selected.push(event.detail.id));
    button.click();
    expect(selected).toEqual(["a"]);
    expect(element.querySelector("button")).toBe(button);
    expect(button.getAttribute("aria-current")).toBe("true");
  });

  test("session list adds sessions and updates statuses", async () => {
    const element = await mount(SessionList, { sessions: [] }, "pi-session-list");
    element.addSession({ id: "new", title: "New" });
    expect(element.querySelector(".empty").hidden).toBe(true);
    const item = element.querySelector('[data-session-id="new"]');
    expect(item.querySelector(".title").textContent).toBe("New");
    expect(visibleStatus(item)).toBe("Running");
    element.setStatus("new", "interrupted");
    expect(visibleStatus(item)).toBe("Interrupted");
  });

  test("session list shows each session's detail as tags only when asked to", async () => {
    const session = { id: "a", detail: "github-actions · chealt/pi" };
    const plain = await mount(SessionList, { sessions: [session] }, "pi-session-list");
    expect(plain.querySelector(".detail").hidden).toBe(true);
    plain.addSession({ id: "b", detail: "local" });
    expect(plain.querySelector('[data-session-id="b"] .detail').hidden).toBe(true);

    const detailed = await mount(
      SessionList,
      { sessions: [session], details: true, empty: "Nothing matches." },
      "pi-session-list"
    );
    const tags = (item) =>
      [...item.querySelectorAll(".detail .tag")].map((tag) => [tag.dataset.kind, tag.textContent]);
    expect(tags(detailed.querySelector('[data-session-id="a"]'))).toEqual([
      ["runner", "github-actions"],
      ["repo", "chealt/pi"],
    ]);
    expect(detailed.querySelector(".detail").hidden).toBe(false);
    detailed.addSession({ id: "b", detail: "local" });
    expect(tags(detailed.querySelector('[data-session-id="b"]'))).toEqual([["local", "local"]]);
    expect(detailed.querySelector('[data-session-id="b"] .detail').hidden).toBe(false);
    expect(detailed.querySelector(".empty").textContent.trim()).toBe("Nothing matches.");
  });

  test("session list shows how long ago each session started", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
    const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const element = await mount(
      SessionList,
      { sessions: [{ id: "a", timestamp: ago(3) }, { id: "b" }] },
      "pi-session-list"
    );
    const age = (id) => element.querySelector(`[data-session-id="${id}"] .age`);
    expect(age("a").textContent.trim()).toBe("3h");
    expect(age("b").hidden).toBe(true);
    element.sync([{ id: "c", timestamp: ago(0) }, { id: "a", timestamp: ago(4) }, { id: "b" }]);
    expect(age("c").textContent).toBe("now");
    expect(age("a").textContent).toBe("4h");
  });

  test("session list syncs with the current sessions, within its limit", async () => {
    const element = await mount(
      SessionList,
      {
        sessions: [
          { id: "b", status: "running" },
          { id: "a", status: "finished" },
          { id: "old", status: "finished" },
        ],
        selected: "old",
        limit: 3,
        basePath: "/s/",
      },
      "pi-session-list"
    );
    element.sync([
      { id: "d", title: "D", status: "running" },
      { id: "c", title: "C", status: "running" },
      { id: "b", status: "finished" },
      { id: "a", status: "finished" },
    ]);
    const ids = [...element.querySelectorAll("[data-session-list] > [data-session-id]")].map(
      (item) => item.dataset.sessionId
    );
    // "a" falls past the limit; the selected "old" stays.
    expect(ids).toEqual(["d", "c", "b", "old"]);
    expect(visibleStatus(element.querySelector('[data-session-id="b"]'))).toBe("Finished");
    expect(element.querySelector('[data-session-id="d"] a').getAttribute("href")).toBe("/s/d");
  });

  test("session list shows and updates each session's token use and cost", async () => {
    const usage = (input, cost) => ({ input, output: 10, cacheRead: 0, cacheWrite: 0, cost });
    const element = await mount(
      SessionList,
      { sessions: [{ id: "a", status: "running", usage: usage(1000, 0.01) }, { id: "b" }] },
      "pi-session-list"
    );
    const line = (id) => element.querySelector(`[data-session-id="${id}"] .usage`);
    expect(line("a").textContent.trim()).toBe("1.0k in · 10 out · $0.01");
    expect(line("a").title).toBe("tokens in 1,000, tokens out 10, cost $0.0100");
    expect(line("b").hidden).toBe(true);

    element.sync([
      { id: "c", status: "running", usage: usage(500, 0.5) },
      { id: "a", status: "finished", usage: usage(3000, 0.03) },
      { id: "b", status: "finished" },
    ]);
    expect(line("a").textContent).toBe("3.0k in · 10 out · $0.03");
    expect(line("c").textContent).toBe("500 in · 10 out · $0.50");
    expect(line("c").hidden).toBe(false);
    expect(line("b").hidden).toBe(true);
  });

  test("session list sync removes sessions that are no longer present", async () => {
    const element = await mount(
      SessionList,
      {
        sessions: [
          { id: "done", status: "running" },
          { id: "busy", status: "running" },
        ],
        empty: "No sessions are running.",
      },
      "pi-session-list"
    );
    element.sync([{ id: "busy", status: "running" }]);
    const ids = [...element.querySelectorAll("[data-session-list] > [data-session-id]")].map(
      (item) => item.dataset.sessionId
    );
    expect(ids).toEqual(["busy"]);
    expect(element.querySelector(".empty").hidden).toBe(true);

    element.sync([]);
    expect(element.querySelectorAll("[data-session-list] > [data-session-id]")).toHaveLength(0);
    expect(element.querySelector(".empty").hidden).toBe(false);
  });

  test("transcript streams messages, thinking and tool calls", async () => {
    const element = await mount(
      Transcript,
      { messages: [{ role: "user", blocks: [{ type: "text", text: "Hi" }] }] },
      "pi-transcript"
    );
    element.addMessage("assistant");
    element.setStreaming(true);
    element.appendThinking("Let me ");
    element.appendThinking("look");
    const call = element.addToolCall({ id: "t1", name: "read", arguments: { path: "a" } });
    element.appendText("Hel");
    element.appendText("lo");
    const message = element.querySelectorAll(".messages .message")[1];
    expect(message.getAttribute("aria-busy")).toBe("true");
    expect(message.querySelectorAll(".thinking")).toHaveLength(1);
    expect(message.querySelector(".thinking .body").textContent).toBe("Let me look");
    expect(message.querySelector(".thinking .preview").textContent).toBe("Let me look");
    expect(message.querySelector(".text").textContent.trim()).toBe("Hello");
    expect(call.querySelector(".name").textContent).toBe("read");
    expect(call.id).toBe("tool-t1");
    expect(visibleStatus(call)).toBe("Running");

    element.toolCall("t1").setError("boom");
    expect(call.dataset.status).toBe("error");
    expect(call.querySelector("details").open).toBe(true);
    expect(call.querySelector("[data-kind=error]").textContent).toBe("boom");
    expect(call.querySelector(".output").classList.contains("error")).toBe(true);
    element.setStreaming(false);
    expect(message.hasAttribute("aria-busy")).toBe(false);
  });

  test("a tool call keeps its times, and ends a timed call when it finishes", async () => {
    const element = await mount(Transcript, { messages: [] }, "pi-transcript");
    element.addMessage("assistant");
    const timed = element.addToolCall({ id: "t1", name: "read", startedAt: 1000 });
    const untimed = element.addToolCall({ id: "t2", name: "read" });
    const given = element.addToolCall({ id: "t3", name: "read", startedAt: 1000, endedAt: 2000 });
    for (const call of [timed, untimed, given]) {
      call.setResult("ok");
    }
    expect(timed.dataset.startedAt).toBe("1000");
    expect(Number(timed.dataset.endedAt)).toBeGreaterThan(1000);
    // A call without times (e.g. replayed from an untimed entry) gets none.
    expect(untimed.dataset.startedAt).toBeUndefined();
    expect(untimed.dataset.endedAt).toBeUndefined();
    expect(given.dataset.endedAt).toBe("2000");
  });

  test("transcript renders streamed Markdown as it grows", async () => {
    const element = await mount(Transcript, {}, "pi-transcript");
    element.addMessage("assistant");
    for (const delta of ["Run `bun", " test`:\n\n```js\nconst a", " = 1;\n```\n\nDone <b>x</b>"]) {
      element.appendText(delta);
    }
    const text = element.querySelector(".text");
    expect(element.querySelectorAll(".text")).toHaveLength(1);
    expect(text.querySelector("p code").textContent).toBe("bun test");
    expect(text.querySelector("pre code").textContent).toBe("const a = 1;\n");
    expect(text.querySelector("b")).toBeNull();
    element.addMessage("user");
    element.appendText("**go**");
    expect(element.querySelector(".message.user .text").textContent).toBe("**go**");
  });

  test("prompt input sends, toggles running and aborts", async () => {
    const element = await mount(PromptInput, {}, "pi-prompt-input");
    const events = [];
    element.addEventListener("pi-prompt", (event) => events.push(["prompt", event.detail.text]));
    element.addEventListener("pi-abort", () => events.push(["abort"]));
    const textarea = element.querySelector("textarea");
    textarea.value = "  hello ";
    element.querySelector("[type=submit]").click();
    expect(events).toEqual([["prompt", "hello"]]);
    expect(textarea.value).toBe("");

    element.running = true;
    expect(element.querySelector("[type=submit]").disabled).toBe(true);
    element.querySelector("[data-action=abort]").click();
    textarea.value = "draft";
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })
    );
    expect(events).toEqual([["prompt", "hello"], ["abort"]]);
    expect(textarea.value).toBe("draft");
  });

  test("a button outside the prompt input posts its form", async () => {
    const element = await mount(
      PromptInput,
      { action: "/s", formId: "prompt", value: "draft" },
      "pi-prompt-input"
    );
    const events = [];
    element.addEventListener("pi-prompt", () => events.push("prompt"));
    const form = element.querySelector("form");
    expect(form.id).toBe("prompt");
    expect(element.querySelector("textarea").value).toBe("draft");
    const submit = (submitter) => {
      const event = new Event("submit", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "submitter", { value: submitter });
      form.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(submit(document.createElement("button"))).toBe(false);
    expect(events).toEqual([]);
    expect(submit(element.querySelector(".send"))).toBe(true);
    expect(events).toEqual(["prompt"]);
  });

  test("a posting prompt input aborts once", async () => {
    const element = await mount(PromptInput, { action: "/s", running: true }, "pi-prompt-input");
    const events = [];
    element.addEventListener("pi-prompt", () => events.push("prompt"));
    element.addEventListener("pi-abort", () => events.push("abort"));
    element.querySelector("[data-action=abort]").click();
    expect(events).toEqual(["abort"]);
    // Both its buttons submit: only sending is off while running.
    element.running = false;
    element.running = true;
    expect(element.querySelector("[data-action=abort]").disabled).toBe(false);
    expect(element.querySelector(".send").disabled).toBe(true);
  });

  test("linked session list sets the link of added sessions", async () => {
    const element = await mount(SessionList, { sessions: [], basePath: "/s/" }, "pi-session-list");
    element.addSession({ id: "a b" });
    element.select("a b");
    const link = element.querySelector("a.item");
    expect(link.getAttribute("href")).toBe("/s/a%20b");
    expect(link.getAttribute("aria-current")).toBe("page");
  });

  test("tool picker reports the checked tools", async () => {
    const element = await mount(
      ToolPicker,
      { tools: [{ name: "read", default: true }, { name: "bash" }] },
      "pi-tool-picker"
    );
    const switches = [...element.querySelectorAll('input[name="tools"]')];
    expect(switches.map((input) => input.getAttribute("role"))).toEqual(["switch", "switch"]);
    expect(switches.every((input) => input.classList.contains("switch"))).toBe(true);
    const changes = [];
    element.addEventListener("pi-config-change", (event) => changes.push(event.detail));
    const bash = element.querySelector('input[value="bash"]');
    bash.checked = true;
    bash.dispatchEvent(new Event("change", { bubbles: true }));
    expect(changes).toEqual([{ tools: ["read", "bash"] }]);
  });

  test("transcript follows its output until the reader scrolls up", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo");
    const scrollY = vi.spyOn(window, "scrollY", "get").mockReturnValue(500);
    const element = await mount(Transcript, {}, "pi-transcript");
    await Promise.resolve();
    const toggle = element.querySelector("[data-follow]");
    const follow = toggle.querySelector("input");
    expect(toggle.hidden).toBe(false);
    expect(follow.checked).toBe(true);
    scrollTo.mockClear();
    element.addMessage("assistant");
    element.appendText("Hi");
    await Promise.resolve();
    expect(scrollTo).toHaveBeenCalled();

    // The page got shorter around a reader at its end: not scrolling up.
    const height = vi
      .spyOn(document.documentElement, "scrollHeight", "get")
      .mockReturnValue(400 + window.innerHeight);
    scrollY.mockReturnValue(400);
    window.dispatchEvent(new Event("scroll"));
    expect(follow.checked).toBe(true);

    scrollY.mockReturnValue(100);
    window.dispatchEvent(new Event("scroll"));
    expect(follow.checked).toBe(false);
    scrollTo.mockClear();
    element.appendText(" there");
    await Promise.resolve();
    expect(scrollTo).not.toHaveBeenCalled();

    follow.checked = true;
    follow.dispatchEvent(new Event("change", { bubbles: true }));
    expect(scrollTo).toHaveBeenCalled();
    element.remove();
    scrollTo.mockRestore();
    scrollY.mockRestore();
    height.mockRestore();
  });
});
