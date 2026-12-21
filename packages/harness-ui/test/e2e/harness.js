import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHarnessHandler } from "@chealt/harness-server";
import { MemorySessionStore, appendArtifacts } from "@chealt/harness-store/interface";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";

// A harness server for the end-to-end tests: an in-memory store, a fake model
// and one seeded session, so every run renders the same pages. Run with
// Bun; `HARNESS_E2E_PORT` sets the port and the token is "e2e".

const TOKEN = "e2e";
const port = Number(process.env.HARNESS_E2E_PORT ?? 4417);

const cwd = mkdtempSync(join(tmpdir(), "harness-ui-e2e-"));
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
  fauxAssistantMessage(fauxToolCall("read", { path: "NOTES.md" }), { stopReason: "toolUse" }),
  fauxAssistantMessage("Hello! The fixture session is ready."),
]);
const session = await (await harnessFetch("/sessions", { method: "POST" })).json();
await harnessFetch(`/sessions/${session.id}/prompt`, {
  method: "POST",
  body: JSON.stringify({ text: "Say hello" }),
});
await handler.idle(session.id);
// Artifacts, as a session that opened a pull request would record them.
appendArtifacts(store, session.id, {
  commits: ["https://github.com/chealt/pi/commit/0123456789abcdef0123456789abcdef01234567"],
  issues: ["https://github.com/chealt/pi/issues/301"],
  prs: ["https://github.com/chealt/pi/pull/325"],
});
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
