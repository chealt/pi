import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHarnessHandler } from "@chealt/harness-server";
import { MemorySessionStore } from "@chealt/harness-store/interface";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";

// A harness server for the visual tests: an in-memory store, a fake model
// and one seeded session, so every run renders the same pages. Run with
// Bun; `HARNESS_FIXTURE_PORT` sets the port and the token is "visual".

const TOKEN = "visual";
const port = Number(process.env.HARNESS_FIXTURE_PORT ?? 4417);

const cwd = mkdtempSync(join(tmpdir(), "harness-ui-visual-"));
const agentDir = join(cwd, ".agent");
const faux = fauxProvider({ models: [{ id: "plain" }] });
const modelRuntime = await ModelRuntime.create({
  modelsPath: null,
  authPath: join(agentDir, "auth.json"),
});
modelRuntime.registerNativeProvider(faux.provider);

const handler = createHarnessHandler({
  store: new MemorySessionStore(),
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

faux.setResponses([fauxAssistantMessage("Hello! The fixture session is ready.")]);
const session = await (await harnessFetch("/sessions", { method: "POST" })).json();
await harnessFetch(`/sessions/${session.id}/prompt`, {
  method: "POST",
  body: JSON.stringify({ text: "Say hello" }),
});
await handler.idle(session.id);
const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: handler.fetch });
console.log(`Visual fixture harness on ${server.url.href}`);

const stop = async () => {
  await handler.close();
  await server.stop(true);
  rmSync(cwd, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
