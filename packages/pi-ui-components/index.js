import { escapeHtml, PiElement } from "./src/element.js";
import {
  modelPickerHtml,
  PiModelPicker,
  PiThinkingPicker,
  PiToolPicker,
  renderModelPicker,
  renderThinkingPicker,
  renderToolPicker,
  THINKING_LEVELS,
  thinkingPickerHtml,
  toolPickerHtml,
} from "./src/components/pickers.js";
import {
  PiPromptInput,
  promptInputHtml,
  renderPromptInput,
} from "./src/components/prompt-input.js";
import {
  PiSessionList,
  renderSessionList,
  sessionListHtml,
} from "./src/components/session-list.js";
import { PiToolCall, renderToolCall, toolCallHtml } from "./src/components/tool-call.js";
import { PiTranscript, renderTranscript, transcriptHtml } from "./src/components/transcript.js";

/** Every element class; `@chealt/pi-ui-components/define` registers them. */
const ELEMENTS = [
  PiSessionList,
  PiTranscript,
  PiToolCall,
  PiPromptInput,
  PiModelPicker,
  PiThinkingPicker,
  PiToolPicker,
];

export {
  ELEMENTS,
  escapeHtml,
  modelPickerHtml,
  PiElement,
  PiModelPicker,
  PiPromptInput,
  PiSessionList,
  PiThinkingPicker,
  PiToolCall,
  PiToolPicker,
  PiTranscript,
  promptInputHtml,
  renderModelPicker,
  renderPromptInput,
  renderSessionList,
  renderThinkingPicker,
  renderToolCall,
  renderToolPicker,
  renderTranscript,
  sessionListHtml,
  THINKING_LEVELS,
  thinkingPickerHtml,
  toolCallHtml,
  toolPickerHtml,
  transcriptHtml,
};
