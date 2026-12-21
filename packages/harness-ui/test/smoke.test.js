import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHarnessHandler } from "@chealt/harness-server";
import { MemorySessionStore } from "@chealt/harness-store/interface";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";

// Runs the built app (`astro build` with the Node adapter) against a
// harness server whose model is a fake that answers from a script.

const TOKEN = "smoke-token";
let cwd;
let faux;
let handler;
let harness;
let app;
let appUrl;

const harnessFetch = (path, init = {}) =>
  fetch(`${harness.url}${path.slice(1)}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
  });

const startHarness = async () => {
  cwd = mkdtempSync(join(tmpdir(), "harness-ui-"));
  const agentDir = join(cwd, ".agent");
  faux = fauxProvider({ models: [{ id: "plain" }] });
  const modelRuntime = await ModelRuntime.create({
    modelsPath: null,
    authPath: join(agentDir, "auth.json"),
  });
  modelRuntime.registerNativeProvider(faux.provider);
  handler = createHarnessHandler({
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
  harness = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler.fetch });
};

// An unused port: the harness already holds its own ephemeral one, so the
// app can't land on it (a random port could), and each retry gets another.
const freePort = async () => {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const { port } = probe;
  await probe.stop(true);
  return port;
};

const startApp = async () => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const port = await freePort();
    appUrl = `http://127.0.0.1:${port}`;
    app = Bun.spawn(["bun", "dist/server/entry.mjs"], {
      cwd: join(import.meta.dir, ".."),
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        HARNESS_URL: harness.url.href,
        HARNESS_TOKEN: TOKEN,
      },
      stdout: "ignore",
      stderr: "inherit",
    });
    for (let wait = 0; wait < 100; wait += 1) {
      // The server exits at once on a taken port: try another.
      if (app.exitCode !== null) {
        break;
      }
      try {
        await fetch(appUrl);
        return;
      } catch {
        await Bun.sleep(100);
      }
    }
    app.kill();
  }
  throw new Error("The app did not start");
};

beforeAll(async () => {
  await startHarness();
  await startApp();
});

afterAll(async () => {
  app?.kill();
  await handler?.close();
  await harness?.stop(true);
  rmSync(cwd, { recursive: true, force: true });
});

describe("harness-ui", () => {
  test("renders a session from the harness on the server", async () => {
    faux.setResponses([fauxAssistantMessage("Hello from the fake model")]);
    const created = await (await harnessFetch("/sessions", { method: "POST" })).json();
    await harnessFetch(`/sessions/${created.id}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text: "Say hello" }),
    });
    await handler.idle(created.id);

    const response = await fetch(`${appUrl}/sessions/${created.id}`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Say hello");
    expect(html).toContain("Hello from the fake model");
    expect(html).toContain(`href="/sessions/${created.id}"`);
    expect(html).not.toContain(TOKEN);

    const missing = await fetch(`${appUrl}/sessions/nope`);
    expect(missing.status).toBe(404);
  });

  test("lists sessions on the sessions page, without device tabs off the Worker", async () => {
    const created = await (await harnessFetch("/sessions", { method: "POST" })).json();
    const html = await (await fetch(`${appUrl}/?device=all`)).text();
    const main = html.slice(html.indexOf("<h2>Sessions</h2>"));
    expect(main).toContain(`href="/sessions/${created.id}"`);
    expect(html).not.toContain('aria-label="Devices"');
  });

  test("links and serves a favicon", async () => {
    const html = await (await fetch(`${appUrl}/`)).text();
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">');
    const icon = await fetch(`${appUrl}/favicon.svg`);
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toContain("image/svg+xml");
  });

  test("sets the saved theme before first paint and renders a toggle", async () => {
    const html = await (await fetch(`${appUrl}/`)).text();
    const head = html.slice(0, html.indexOf("</head>"));
    // Inline in <head>, so it runs before the body paints.
    expect(head).toContain('localStorage.getItem("harness-theme")');
    expect(head).toContain("document.documentElement.dataset.theme = theme");
    expect(html).toMatch(/<button[^>]*data-theme-toggle[^>]*aria-pressed="false"/);
  });

  test("starts a session and prompts with form posts", async () => {
    faux.setResponses([fauxAssistantMessage("First answer")]);
    const origin = { origin: appUrl };
    const created = await fetch(`${appUrl}/`, {
      method: "POST",
      redirect: "manual",
      headers: origin,
      body: new URLSearchParams({ text: "Start here" }),
    });
    expect(created.status).toBe(303);
    const path = created.headers.get("location");
    const id = decodeURIComponent(path.split("/").pop());
    await handler.idle(id);
    expect(await (await fetch(`${appUrl}${path}`)).text()).toContain("First answer");

    faux.setResponses([fauxAssistantMessage("Second answer")]);
    const prompted = await fetch(`${appUrl}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: origin,
      body: new URLSearchParams({ intent: "prompt", text: "Go on" }),
    });
    expect(prompted.status).toBe(303);
    await handler.idle(id);
    expect(await (await fetch(`${appUrl}${path}`)).text()).toContain("Second answer");
  });

  test("proxies the API and event stream with the server's token", async () => {
    const sessions = await (await fetch(`${appUrl}/api/sessions`)).json();
    expect(sessions.length).toBeGreaterThan(0);
    const controller = new AbortController();
    const events = await fetch(`${appUrl}/api/sessions/${sessions[0].id}/events`, {
      signal: controller.signal,
    });
    expect(events.headers.get("content-type")).toContain("text/event-stream");
    const reader = events.body.getReader();
    let text = "";
    while (!text.includes("event: status")) {
      const { value } = await reader.read();
      text += new TextDecoder().decode(value);
    }
    controller.abort();
    expect(text).toContain("event: entry");
  });

  test("has no accounts without harness-cloud", async () => {
    for (const path of ["/login", "/register", "/account", "/device", "/devices", "/tokens"]) {
      expect((await fetch(`${appUrl}${path}`, { redirect: "manual" })).status).toBe(404);
    }
    const passkey = await fetch(`${appUrl}/auth/passkey/login/options`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: appUrl },
      body: "{}",
    });
    expect(passkey.status).toBe(404);
  });
});
