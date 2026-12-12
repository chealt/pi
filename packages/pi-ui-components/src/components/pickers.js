import { PiElement, elementHtml, escapeHtml } from "../element.js";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const option = (value, label, selected, disabled = false) =>
  `<option value="${escapeHtml(value)}"${selected ? " selected" : ""}${
    disabled ? " disabled" : ""
  }>${escapeHtml(label)}</option>`;

const select = (name, label, options, disabled) =>
  `<label class="pi-picker"><span class="pi-picker__label">${label}</span><select name="${name}"${
    disabled ? " disabled" : ""
  }>${options.join("")}</select></label>`;

/**
 * Models: `{ models: [{ id, name, provider, available }], value,
 * disabled }`, as `GET /models` returns them. Changing it fires
 * `pi-config-change` with `{ model }`.
 */
const renderModelPicker = (data = {}) =>
  select(
    "model",
    "Model",
    [
      option("", "Default", !data.value),
      ...(data.models ?? []).map((model) =>
        option(
          model.id,
          `${model.name} (${model.provider})${model.available === false ? " – no credentials" : ""}`,
          model.id === data.value,
          model.available === false
        )
      ),
    ],
    data.disabled
  );

/**
 * Thinking levels: `{ value, levels, disabled }`. Changing it fires
 * `pi-config-change` with `{ thinking }`.
 */
const renderThinkingPicker = (data = {}) =>
  select(
    "thinking",
    "Thinking",
    [
      option("", "Default", !data.value),
      ...(data.levels ?? THINKING_LEVELS).map((level) =>
        option(level, level, level === data.value)
      ),
    ],
    data.disabled
  );

/**
 * Tools: `{ tools: [{ name, description, default }], value, disabled }`,
 * as `GET /tools` returns them; without a `value`, the `default` tools are
 * checked. Changing it fires `pi-config-change` with `{ tools }`.
 */
const renderToolPicker = (data = {}) => {
  const tools = data.tools ?? [];
  const active = new Set(
    data.value ?? tools.filter((tool) => tool.default).map((tool) => tool.name)
  );
  const items = tools.map(
    (tool) =>
      `<li><label title="${escapeHtml(tool.description)}"><input type="checkbox" name="tools" value="${escapeHtml(
        tool.name
      )}"${active.has(tool.name) ? " checked" : ""}${data.disabled ? " disabled" : ""}> ${escapeHtml(
        tool.name
      )}</label></li>`
  );
  return `<fieldset class="pi-picker pi-tool-picker"><legend class="pi-picker__label">Tools</legend><ul>${items.join(
    ""
  )}</ul></fieldset>`;
};

const modelPickerHtml = (data) => elementHtml("pi-model-picker", renderModelPicker, data);
const thinkingPickerHtml = (data) => elementHtml("pi-thinking-picker", renderThinkingPicker, data);
const toolPickerHtml = (data) => elementHtml("pi-tool-picker", renderToolPicker, data);

class SelectPicker extends PiElement {
  static events = { change: "onChange" };

  onChange(event) {
    const { name, value } = event.target;
    this.update({ value: value || undefined });
    this.emit("pi-config-change", { [name]: value || undefined });
  }
}

class PiModelPicker extends SelectPicker {
  static tag = "pi-model-picker";
  static render = renderModelPicker;
  static defaults = { models: [] };
}

class PiThinkingPicker extends SelectPicker {
  static tag = "pi-thinking-picker";
  static render = renderThinkingPicker;
  static defaults = {};
}

class PiToolPicker extends PiElement {
  static tag = "pi-tool-picker";
  static render = renderToolPicker;
  static defaults = { tools: [] };
  static events = { change: "onChange" };

  onChange() {
    const tools = [...this.querySelectorAll('input[name="tools"]:checked')].map(
      (input) => input.value
    );
    this.update({ value: tools });
    this.emit("pi-config-change", { tools });
  }
}

export {
  PiModelPicker,
  PiThinkingPicker,
  PiToolPicker,
  THINKING_LEVELS,
  modelPickerHtml,
  renderModelPicker,
  renderThinkingPicker,
  renderToolPicker,
  thinkingPickerHtml,
  toolPickerHtml,
};
