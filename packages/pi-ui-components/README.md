# @chealt/pi-ui-components

Astro components and custom elements for the pi durable harness UI.
Astro renders all the HTML; the custom elements, in plain JavaScript with
no framework, add behaviour to that markup and never render HTML
themselves.

## Components

Import them by path, e.g. `@chealt/pi-ui-components/SessionList.astro`.
Each renders its custom element with the markup inside, and a `<script>`
that registers the element.

| Component              | Props                                            | Element                | Events                             |
| ---------------------- | ------------------------------------------------ | ---------------------- | ---------------------------------- |
| `SessionList.astro`    | `sessions: [{ id, title, status }]`, `selected`  | `<pi-session-list>`    | `pi-select-session` `{ id }`       |
| `Transcript.astro`     | `messages: [{ role, blocks }]`, `streaming`      | `<pi-transcript>`      |                                    |
| `ToolCall.astro`       | `name`, `arguments`, `status`, `result`, `error` | `<pi-tool-call>`       |                                    |
| `PromptInput.astro`    | `running`, `disabled`, `placeholder`             | `<pi-prompt-input>`    | `pi-prompt` `{ text }`, `pi-abort` |
| `ModelPicker.astro`    | `models` (`GET /models`), `value`, `disabled`    | `<pi-model-picker>`    | `pi-config-change` `{ model }`     |
| `ThinkingPicker.astro` | `levels`, `value`, `disabled`                    | `<pi-thinking-picker>` | `pi-config-change` `{ thinking }`  |
| `ToolPicker.astro`     | `tools` (`GET /tools`), `value`, `disabled`      | `<pi-tool-picker>`     | `pi-config-change` `{ tools }`     |

A session `status` is `running`, `finished` or `interrupted`. A transcript
block is `{ type: "text", text }`, `{ type: "thinking", text }` (collapsible)
or `{ type: "tool", …ToolCall props }`. A tool call `status` is `pending`,
`done` or `error`.

```astro
---
import SessionList from "@chealt/pi-ui-components/SessionList.astro";
const sessions = await client.listSessions();
---
<SessionList sessions={sessions} />
```

## Live updates

The elements update the server-rendered markup in place. New content is
cloned from `<template>`s that the Astro components render inside the
element, so even streamed content comes from Astro markup:

- `<pi-transcript>`: `addMessage(role)`, `appendText(delta)`,
  `appendThinking(delta)`, `addToolCall({ id, name, arguments })`,
  `toolCall(id)` and `setStreaming(streaming)`.
- `<pi-tool-call>`: `setCall({ id, name, arguments })`, `setResult(result)`
  and `setError(error)`.
- `<pi-session-list>`: `addSession({ id, title, status })`,
  `setStatus(id, status)` and `select(id)`.
- `<pi-prompt-input>`: `running` and `disabled`.
- Pickers: `value`.

The element classes are exported from `@chealt/pi-ui-components/elements`.
Elements never fetch; wire them to the client below.

## Styles

Each component imports its own co-located CSS and the shared
`global.css`, so a page gets exactly the styles it uses. Theme them by
overriding the `--pi-` variables in
[`global.css`](src/components/global.css) (`--pi-color-text`,
`--pi-color-accent`, `--pi-color-error`, `--pi-spacing-sm`, `--pi-radius`,
…). Colors use `light-dark()`, so they follow the system theme; set
`data-theme="light"` or `data-theme="dark"` on `<html>` to force one. The
CSS follows the [CSS guidelines](../../docs/CSS_GUIDELINES.md).

## Client

`@chealt/pi-ui-components/client` wraps the
[harness server API](../harness-server/README.md):

```js
import { createHarnessClient } from "@chealt/pi-ui-components/client";

const client = createHarnessClient({ baseUrl: "http://127.0.0.1:4317", token });
await client.prompt(sessionId, "Fix the failing test");
const subscription = client.subscribe(sessionId, {
  onEntry: (entry, index) => {},
  onAgent: (event) => {},
  onStatus: ({ running }) => {},
});
subscription.close();
```

It has `listSessions`, `createSession`, `getSession`, `updateConfig`,
`prompt`, `resume`, `abort`, `listModels`, `listTools` and `subscribe`.
Failed requests throw a `HarnessApiError` with the `status`. The event
stream reconnects with backoff and resumes after the last entry it saw.
