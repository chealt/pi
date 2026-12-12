import { describe, expect, test } from "bun:test";
import {
  escapeHtml,
  renderModelPicker,
  renderPromptInput,
  renderSessionList,
  renderThinkingPicker,
  renderToolCall,
  renderToolPicker,
  renderTranscript,
  sessionListHtml,
} from "../index.js";

const parse = (html) => {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
};

describe("render functions", () => {
  test("escape HTML", () => {
    expect(escapeHtml(`<a href="x">&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;"
    );
    expect(
      renderTranscript({ messages: [{ role: "user", blocks: [{ type: "text", text: "<b>" }] }] })
    ).not.toContain("<b>");
  });

  test("session list shows statuses and the selection", () => {
    const html = parse(
      renderSessionList({
        selected: "b",
        sessions: [
          { id: "a", status: "running" },
          { id: "b", title: "Bug fix", status: "interrupted" },
        ],
      })
    );
    const buttons = html.querySelectorAll("button");
    expect(buttons[0].textContent).toBe("a Running");
    expect(buttons[1].getAttribute("aria-current")).toBe("true");
    expect(buttons[1].textContent).toBe("Bug fix Interrupted");
    expect(renderSessionList({ sessions: [] })).toContain("No sessions yet.");
  });

  test("transcript renders text, collapsible thinking and tool calls", () => {
    const html = parse(
      renderTranscript({
        streaming: true,
        messages: [
          { role: "user", blocks: [{ type: "text", text: "Hi" }] },
          {
            role: "assistant",
            blocks: [
              { type: "thinking", text: "Hmm" },
              {
                type: "tool",
                name: "read",
                arguments: { path: "a" },
                status: "done",
                result: "ok",
              },
              { type: "text", text: "Hel" },
            ],
          },
        ],
      })
    );
    const [user, assistant] = html.querySelectorAll("li");
    expect(user.getAttribute("aria-busy")).toBeNull();
    expect(assistant.getAttribute("aria-busy")).toBe("true");
    expect(assistant.querySelector("details.pi-transcript__thinking").hasAttribute("open")).toBe(
      false
    );
    expect(assistant.querySelector("pi-tool-call").getAttribute("data-state")).toContain('"read"');
  });

  test("tool call shows pending, result and error", () => {
    expect(
      parse(renderToolCall({ name: "bash", arguments: { cmd: "ls" } })).querySelector(
        "[role=status]"
      ).textContent
    ).toBe("Running");
    const done = parse(renderToolCall({ name: "bash", status: "done", result: { ok: true } }));
    expect(done.querySelector("[data-kind=result]").textContent).toContain('"ok": true');
    const failed = parse(renderToolCall({ name: "bash", status: "error", error: "boom" }));
    expect(failed.querySelector("details").hasAttribute("open")).toBe(true);
    expect(failed.querySelector("[data-kind=error]").textContent).toBe("boom");
  });

  test("prompt input shows abort only while running", () => {
    expect(renderPromptInput({})).not.toContain("Abort");
    const running = parse(renderPromptInput({ running: true }));
    expect(running.querySelector("[data-action=abort]")).not.toBeNull();
    expect(running.querySelector("[type=submit]").disabled).toBe(true);
  });

  test("pickers select the current value", () => {
    const models = parse(
      renderModelPicker({
        value: "a/x",
        models: [
          { id: "a/x", name: "X", provider: "a", available: true },
          { id: "b/y", name: "Y", provider: "b", available: false },
        ],
      })
    );
    expect(models.querySelector("select").value).toBe("a/x");
    expect(models.querySelector('option[value="b/y"]').disabled).toBe(true);
    expect(
      parse(renderThinkingPicker({ value: "high" })).querySelector("option[selected]").value
    ).toBe("high");
    const tools = parse(
      renderToolPicker({
        tools: [
          { name: "read", default: true },
          { name: "bash", default: false },
        ],
      })
    );
    expect([...tools.querySelectorAll("input:checked")].map((input) => input.value)).toEqual([
      "read",
    ]);
  });

  test("element HTML carries its state", () => {
    expect(sessionListHtml({ sessions: [] })).toStartWith(
      '<pi-session-list data-state="{&quot;sessions&quot;:[]}">'
    );
  });
});
