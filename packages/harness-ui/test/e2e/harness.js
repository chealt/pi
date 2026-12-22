import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHarnessHandler } from "@chealt/harness-server";
import {
  MemorySessionStore,
  appendArtifactEvents,
  appendArtifacts,
} from "@chealt/harness-store/interface";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";

// A harness server for the end-to-end tests: an in-memory store, a fake model
// and seeded sessions, so every run renders the same pages. Run with
// Bun; `HARNESS_E2E_PORT` sets the port and the token is "e2e".

const TOKEN = "e2e";
const port = Number(process.env.HARNESS_E2E_PORT ?? 4417);

// A fixed working directory, not a temporary one, so the sessions list
// shows the same path in every screenshot. Cleared first in case a run
// didn't stop cleanly.
const cwd = "/tmp/harness-ui-e2e";
rmSync(cwd, { recursive: true, force: true });
mkdirSync(cwd, { recursive: true });
// Deterministic input for the fixture's tool call, so its result is the same
// in every screenshot.
writeFileSync(join(cwd, "NOTES.md"), "The fixture notes.\n");
const agentDir = join(cwd, ".agent");
const faux = fauxProvider({ models: [{ id: "plain" }] });
const modelRuntime = await ModelRuntime.create({
  modelsPath: null,
  authPath: join(agentDir, "auth.json"),
});
modelRuntime.registerNativeProvider(faux.provider);

const store = new MemorySessionStore();
const handler = createHarnessHandler({
  store,
  cwd,
  token: TOKEN,
  configDefaults: { model: `${faux.getModel().provider}/plain` },
  harnessOptions: {
    agentDir,
    modelRuntime,
    builtinExtensions: false,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    },
    settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted: false }),
  },
});

// Seeded through the handler before the server listens, so the app never
// sees an empty harness.
const harnessFetch = (path, init = {}) =>
  handler.fetch(
    new Request(`http://fixture${path}`, {
      ...init,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    })
  );

// The session starts at a fixed time, so its title (the time it started)
// is the same in every screenshot.
const RealDate = Date;
const SEEDED_AT = RealDate.parse("2026-01-01T09:00:00Z");
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length === 0 ? [SEEDED_AT] : args));
  }

  static now() {
    return SEEDED_AT;
  }
};

faux.setResponses([
  fauxAssistantMessage(
    [
      fauxThinking("The user wants a greeting. I'll read the notes first, then say hello."),
      fauxToolCall("read", { path: "NOTES.md" }),
    ],
    { stopReason: "toolUse" }
  ),
  fauxAssistantMessage(fauxToolCall("bash", { command: "echo ready" }), { stopReason: "toolUse" }),
  fauxAssistantMessage(fauxToolCall("read", { path: "NOTES.md" }), { stopReason: "toolUse" }),
  fauxAssistantMessage("Hello! The fixture session is ready."),
]);
const session = await (await harnessFetch("/sessions", { method: "POST" })).json();
await harnessFetch(`/sessions/${session.id}/prompt`, {
  method: "POST",
  body: JSON.stringify({ text: "Say hello" }),
});
await handler.idle(session.id);
// The messages re-timed: each reply a few seconds after the last message,
// each tool call taking a planned time (ms), so the side panel's bars have
// the same widths in every screenshot.
const DURATIONS = [2000, 6000, 1000];
const REPLY_AFTER = 5000;
{
  let time = SEEDED_AT;
  let calls = 0;
  const retimed = store.read(session.id).map((entry) => {
    const role = entry?.type === "message" ? entry.message?.role : undefined;
    if (role === "assistant") {
      time += REPLY_AFTER;
    } else if (role === "toolResult") {
      time += DURATIONS[calls] ?? 0;
      calls += 1;
    } else if (role !== "user") {
      return entry;
    }
    return { ...entry, timestamp: new RealDate(time).toISOString() };
  });
  store.write(session.id, retimed);
}
// Artifacts, as a session that opened a pull request would record them,
// and what its tool call did to each, so the side panel links every event
// to the call.
const commit = "0123456789abcdef0123456789abcdef01234567";
const commitUrl = `https://github.com/chealt/pi/commit/${commit}`;
const issueUrl = "https://github.com/chealt/pi/issues/301";
const prUrl = "https://github.com/chealt/pi/pull/325";
appendArtifacts(store, session.id, {
  commits: [commitUrl],
  issues: [issueUrl],
  prs: [prUrl],
});
const toolCallId = store
  .read(session.id)
  .flatMap((entry) =>
    entry?.type === "message" && Array.isArray(entry.message?.content) ? entry.message.content : []
  )
  .find((part) => part?.type === "toolCall")?.id;
appendArtifactEvents(store, session.id, [
  { kind: "commit", action: "created", ref: commit, url: commitUrl, toolCallId },
  { kind: "commit", action: "pushed", ref: commit, url: commitUrl, toolCallId },
  { kind: "issue", action: "created", ref: "chealt/pi#301", url: issueUrl, toolCallId },
  { kind: "pr", action: "created", ref: "chealt/pi#325", url: prUrl, toolCallId },
  {
    kind: "pr",
    action: "commented",
    ref: "chealt/pi#325",
    url: `${prUrl}#issuecomment-1`,
    toolCallId,
  },
]);
// Two earlier sessions, stored without running them, so the session list
// shows several: each a header (as the harness writes it) and a first
// prompt, in a directory of its own.
const [seededHeader] = store.read(session.id);
for (const [index, { id, cwd: directory, prompt }] of [
  { id: "seeded-docs", cwd: join(cwd, "docs"), prompt: "Proofread the README" },
  { id: "seeded-tests", cwd: join(cwd, "tests"), prompt: "Add a test for the date parser" },
].entries()) {
  const timestamp = new RealDate(SEEDED_AT - (index + 1) * 3_600_000).toISOString();
  store.write(id, [
    { ...seededHeader, id, cwd: directory, timestamp },
    {
      type: "message",
      id: `${id}-prompt`,
      parentId: null,
      timestamp,
      message: { role: "user", content: [{ type: "text", text: prompt }], timestamp: 0 },
    },
  ]);
}
globalThis.Date = RealDate;
const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: handler.fetch });
console.warn(`End-to-end harness on ${server.url.href}`);

const stop = async () => {
  await handler.close();
  await server.stop(true);
  rmSync(cwd, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
