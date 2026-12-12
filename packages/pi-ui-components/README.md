# @chealt/pi-ui-components

Framework-free custom elements for the pi durable harness UI, in plain
JavaScript and CSS. Each element has a pure render function
(data → HTML string) that also runs on the server, so Astro
(`@chealt/pi-ui-astro`) can render real markup and the element adopts it on
the client without re-rendering.

## Elements

| Element                | Data                                              | Events                             |
| ---------------------- | ------------------------------------------------- | ---------------------------------- |
| `<pi-session-list>`    | `{ sessions: [{ id, title, status }], selected }` | `pi-select-session` `{ id }`       |
| `<pi-transcript>`      | `{ messages: [{ role, blocks }], streaming }`     |                                    |
| `<pi-tool-call>`       | `{ name, arguments, status, result, error }`      |                                    |
| `<pi-prompt-input>`    | `{ running, disabled, placeholder }`              | `pi-prompt` `{ text }`, `pi-abort` |
| `<pi-model-picker>`    | `{ models, value, disabled }` (`GET /models`)     | `pi-config-change` `{ model }`     |
| `<pi-thinking-picker>` | `{ value, levels, disabled }`                     | `pi-config-change` `{ thinking }`  |
| `<pi-tool-picker>`     | `{ tools, value, disabled }` (`GET /tools`)       | `pi-config-change` `{ tools }`     |

A session `status` is `running`, `finished` or `interrupted`. A transcript
block is `{ type: "text", text }`, `{ type: "thinking", text }` (collapsible)
or `{ type: "tool", …tool call data }`. A tool call `status` is `pending`,
`done` or `error`.

Elements never fetch: set `element.data` (or `element.update(changes)`) and
listen for their events, which bubble.

## Server-side rendering

Every element has `render…(data)`, which returns its inner HTML, and
`…Html(data)`, which returns the whole element with its data in
`data-state`:

```astro
---
import { sessionListHtml } from "@chealt/pi-ui-components";
const sessions = await client.listSessions();
---
<Fragment set:html={sessionListHtml({ sessions })} />
<script>
  import "@chealt/pi-ui-components/define";
</script>
```

On connect, an element with `data-state` takes its data from it and keeps
the markup as it is; one without renders from its `data`.

## Styles

Import `@chealt/pi-ui-components/styles.css` and theme with the custom
properties it defines (`--pi-fg`, `--pi-bg`, `--pi-accent`, `--pi-running`,
`--pi-error`, `--pi-radius`, `--pi-gap`, …). The defaults follow the system
colours.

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
