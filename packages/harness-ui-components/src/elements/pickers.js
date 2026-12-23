import { define, PiElement } from "./element.js";

/**
 * A `<select>` picker rendered by `ModelPicker.astro` or
 * `ThinkingPicker.astro`. Changing it fires `pi-config-change` with
 * `{ [name]: value }`; "Default" is `undefined`.
 */
class SelectPicker extends PiElement {
  static events = { change: "onChange" };

  get value() {
    return this.querySelector("select").value || undefined;
  }

  set value(value) {
    this.querySelector("select").value = value ?? "";
  }

  onChange(event) {
    this.emit("pi-config-change", { [event.target.name]: event.target.value || undefined });
  }
}

class PiModelPicker extends SelectPicker {
  static tag = "pi-model-picker";
}

class PiThinkingPicker extends SelectPicker {
  static tag = "pi-thinking-picker";
}

/**
 * Tool checkboxes rendered by `ToolPicker.astro`. Changing them fires
 * `pi-config-change` with `{ tools }`.
 */
class PiToolPicker extends PiElement {
  static tag = "pi-tool-picker";
  static events = { change: "onChange" };

  get value() {
    return [...this.querySelectorAll('input[name="tools"]:checked')].map((input) => input.value);
  }

  set value(tools) {
    for (const input of this.querySelectorAll('input[name="tools"]')) {
      input.checked = tools.includes(input.value);
    }
    this.#count();
  }

  #count() {
    this.querySelector("[data-tool-count]").textContent = String(this.value.length);
  }

  onChange() {
    this.#count();
    this.emit("pi-config-change", { tools: this.value });
  }
}

define(PiModelPicker);
define(PiThinkingPicker);
define(PiToolPicker);

export { PiModelPicker, PiThinkingPicker, PiToolPicker };
