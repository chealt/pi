import { describe, expect, test } from "vitest";
import Button from "../src/components/Button.astro";
import Form from "../src/components/Form.astro";
import Radio from "../src/components/Radio.astro";
import Select from "../src/components/Select.astro";
import TextField from "../src/components/TextField.astro";
import { parse } from "./dom.js";
import { render } from "./render.js";

describe("form components", () => {
  test("form passes its attributes through and keeps its content", async () => {
    const root = parse(
      await render(
        Form,
        { method: "post", class: "stack", "data-x": "1" },
        { default: "<p>hi</p>" }
      )
    );
    const form = root.querySelector("form");
    expect(form.getAttribute("method")).toBe("post");
    expect(form.className).toBe("stack");
    expect(form.dataset.x).toBe("1");
    expect(form.querySelector("p").textContent).toBe("hi");
  });

  test("button submits by default, unless typed otherwise", async () => {
    const submit = parse(await render(Button, { name: "intent" }, { default: "Go" }));
    expect(submit.querySelector("button").getAttribute("type")).toBe("submit");
    expect(submit.querySelector("button").getAttribute("name")).toBe("intent");
    expect(submit.querySelector("button").textContent).toBe("Go");
    const plain = parse(await render(Button, { type: "button" }));
    expect(plain.querySelector("button").getAttribute("type")).toBe("button");
  });

  test("text field labels its input and passes attributes to it", async () => {
    const root = parse(
      await render(TextField, { label: "Name", class: "wide", name: "label", required: true })
    );
    const label = root.querySelector("label");
    expect(label.classList.contains("wide")).toBe(true);
    expect(label.querySelector(".caption").textContent).toBe("Name");
    const input = label.querySelector("input");
    expect(input.getAttribute("name")).toBe("label");
    expect(input.hasAttribute("required")).toBe(true);
    expect(input.hasAttribute("class")).toBe(false);
  });

  test("select labels its options", async () => {
    const root = parse(
      await render(
        Select,
        { label: "Status", name: "status", disabled: true },
        { default: '<option value="">Any</option>' }
      )
    );
    const select = root.querySelector("label select.select");
    expect(root.querySelector(".caption").textContent).toBe("Status");
    expect(select.getAttribute("name")).toBe("status");
    expect(select.disabled).toBe(true);
    expect(select.querySelectorAll("option")).toHaveLength(1);
  });

  test("radio labels itself with its content", async () => {
    const root = parse(
      await render(Radio, { name: "theme", value: "dark", checked: true }, { default: "Dark" })
    );
    const input = root.querySelector("label input");
    expect(input.getAttribute("type")).toBe("radio");
    expect(input.getAttribute("value")).toBe("dark");
    expect(input.checked).toBe(true);
    expect(root.querySelector("label").textContent.trim()).toBe("Dark");
  });
});
