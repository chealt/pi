import { describe, expect, test } from "bun:test";
import "../src/define.js";
import { promptInputHtml, sessionListHtml, toolPickerHtml, transcriptHtml } from "../index.js";

const mount = (html) => {
  document.body.innerHTML = html;
  return document.body.firstElementChild;
};

describe("elements", () => {
  test("adopt server-rendered markup without re-rendering", () => {
    const data = { sessions: [{ id: "a", status: "finished" }] };
    document.body.innerHTML = "";
    const template = document.createElement("template");
    template.innerHTML = sessionListHtml(data);
    const marker = template.content.querySelector("button");
    marker.dataset.marker = "ssr";
    document.body.append(template.content);
    const element = document.querySelector("pi-session-list");
    expect(element.data).toEqual(data);
    expect(element.querySelector("button").dataset.marker).toBe("ssr");
    expect(element.hasAttribute("data-state")).toBe(false);
  });

  test("render on the client when there is no server markup", () => {
    const element = document.createElement("pi-transcript");
    element.data = { messages: [{ role: "user", blocks: [{ type: "text", text: "Hi" }] }] };
    document.body.replaceChildren(element);
    expect(element.querySelector(".pi-transcript__text").textContent).toBe("Hi");
    element.update({ streaming: true });
    expect(element.querySelector("li").getAttribute("aria-busy")).toBe("true");
  });

  test("hydrated elements handle events", () => {
    const element = mount(sessionListHtml({ sessions: [{ id: "a" }, { id: "b" }] }));
    const selected = [];
    element.addEventListener("pi-select-session", (event) => selected.push(event.detail.id));
    element.querySelectorAll("button")[1].click();
    expect(selected).toEqual(["b"]);
    expect(element.querySelectorAll("button")[1].getAttribute("aria-current")).toBe("true");
  });

  test("nested tool calls hydrate inside a transcript", () => {
    const element = mount(
      transcriptHtml({
        messages: [
          { role: "assistant", blocks: [{ type: "tool", name: "read", status: "pending" }] },
        ],
      })
    );
    expect(element.querySelector("pi-tool-call").data.name).toBe("read");
  });

  test("prompt input sends, keeps typing across renders and aborts", () => {
    const element = mount(promptInputHtml({}));
    const events = [];
    element.addEventListener("pi-prompt", (event) => events.push(["prompt", event.detail.text]));
    element.addEventListener("pi-abort", () => events.push(["abort"]));
    const textarea = element.querySelector("textarea");
    textarea.value = "  hello ";
    element.querySelector("form").requestSubmit();
    expect(events).toEqual([["prompt", "hello"]]);
    expect(textarea.value).toBe("");

    element.querySelector("textarea").value = "draft";
    element.update({ running: true });
    expect(element.querySelector("textarea").value).toBe("draft");
    element.querySelector("[data-action=abort]").click();
    element
      .querySelector("textarea")
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    expect(events).toEqual([["prompt", "hello"], ["abort"]]);
  });

  test("tool picker reports the checked tools", () => {
    const element = mount(
      toolPickerHtml({ tools: [{ name: "read", default: true }, { name: "bash" }] })
    );
    const changes = [];
    element.addEventListener("pi-config-change", (event) => changes.push(event.detail));
    const bash = element.querySelector('input[value="bash"]');
    bash.checked = true;
    bash.dispatchEvent(new Event("change", { bubbles: true }));
    expect(changes).toEqual([{ tools: ["read", "bash"] }]);
  });
});
