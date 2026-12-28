import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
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
        // No issue tracker, whatever the shell has: the pages show the setup.
        GITHUB_TOKEN: "",
        LINEAR_API_KEY: "",
        JIRA_BASE_URL: "",
        BITBUCKET_API_TOKEN: "",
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
    expect(html).not.toContain(TOKEN);

    const missing = await fetch(`${appUrl}/sessions/nope`);
    expect(missing.status).toBe(404);
  });

  test("shows the dashboard on the home page; the session list starts no sessions", async () => {
    const created = await (await harnessFetch("/sessions", { method: "POST" })).json();
    const home = await fetch(`${appUrl}/`, { redirect: "manual" });
    expect(home.status).toBe(200);
    const homeHtml = await home.text();
    expect(homeHtml).toContain("Needs attention");
    expect(homeHtml).toContain("Connect an issue tracker");
    expect(homeHtml).toContain('href="https://harness.chealt.com/docs/issue-sources"');
    const issuesHtml = await (await fetch(`${appUrl}/issues`)).text();
    expect(issuesHtml).toContain("Connect an issue tracker");
    const html = await (await fetch(`${appUrl}/sessions`)).text();
    expect(html).toContain(`href="/sessions/${created.id}"`);
    expect(html).not.toContain("New session");
  });

  test("lists running sessions behind an L2 nav link", async () => {
    const html = await (await fetch(`${appUrl}/sessions/running`)).text();
    expect(html).toMatch(/<h1[^>]*>Running sessions<\/h1>/);
    expect(html).toMatch(/href="\/sessions\/running"[^>]*aria-current="page"/);
    expect(html).toContain("&quot;status&quot;:&quot;running&quot;");
    const all = await (await fetch(`${appUrl}/sessions`)).text();
    expect(all).toContain('href="/sessions/running"');
  });

  test("declares the charset of stylesheets with non-ASCII characters", async () => {
    const dir = join(import.meta.dir, "../dist/client/_astro");
    const sheets = readdirSync(dir)
      .filter((name) => name.endsWith(".css"))
      .map((name) => readFileSync(join(dir, name), "utf8"))
      .filter((css) => /[^\0-\x7f]/.test(css));
    expect(sheets.length).toBeGreaterThan(0);
    expect(sheets.filter((css) => !css.startsWith('@charset "utf-8";'))).toEqual([]);
  });

  test("links and serves a favicon", async () => {
    const html = await (await fetch(`${appUrl}/sessions`)).text();
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">');
    const icon = await fetch(`${appUrl}/favicon.svg`);
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toContain("image/svg+xml");
  });

  test("sets the saved theme before first paint", async () => {
    const html = await (await fetch(`${appUrl}/sessions`)).text();
    const head = html.slice(0, html.indexOf("</head>"));
    // Inline in <head>, so it runs before the body paints.
    expect(head).toContain('localStorage.getItem("harness-theme")');
    expect(head).toContain("document.documentElement.dataset.theme = theme");
  });

  test("says runners need harness-cloud on a harness without it", async () => {
    // harness-server has no /v1/runners: a 404 with the token, not a 401
    // that would send the user to sign in.
    const page = await fetch(`${appUrl}/runners`, { redirect: "manual" });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Runners need a harness-cloud account.");
  });

  test("renders settings without accounts and saves the language cookie", async () => {
    const page = await fetch(`${appUrl}/settings`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('name="language"');
    const save = (language) =>
      fetch(`${appUrl}/settings`, {
        method: "POST",
        redirect: "manual",
        headers: { origin: appUrl },
        body: new URLSearchParams({ language }),
      });
    const saved = await save("en");
    expect(saved.status).toBe(303);
    expect(saved.headers.get("location")).toBe("/settings");
    expect(saved.headers.get("set-cookie")).toContain("harness-lang=en");
    expect((await save("xx")).headers.get("set-cookie")).toContain("harness-lang=en");
  });

  test("prompts a session with form posts", async () => {
    faux.setResponses([fauxAssistantMessage("First answer")]);
    const origin = { origin: appUrl };
    const { id } = await (await harnessFetch("/sessions", { method: "POST" })).json();
    const path = `/sessions/${encodeURIComponent(id)}`;
    const prompted = await fetch(`${appUrl}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: origin,
      body: new URLSearchParams({ intent: "prompt", text: "Go on" }),
    });
    expect(prompted.status).toBe(303);
    await handler.idle(id);
    expect(await (await fetch(`${appUrl}${path}`)).text()).toContain("First answer");
  });

  test("dismisses a session's question with a form post", async () => {
    faux.setResponses([fauxAssistantMessage("Shall I open the PR?")]);
    const { id } = await (await harnessFetch("/sessions", { method: "POST" })).json();
    await harnessFetch(`/sessions/${id}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text: "Fix it" }),
    });
    await handler.idle(id);
    const url = `${appUrl}/sessions/${id}`;
    const pageStatus = async () => {
      const html = await (await fetch(url)).text();
      return html.match(/data-last-event-id="\d+" data-status="(\w+)"/)?.[1];
    };
    expect(await pageStatus()).toBe("waiting");
    const dismissed = await fetch(url, {
      method: "POST",
      redirect: "manual",
      headers: { origin: appUrl },
      body: new URLSearchParams({ intent: "dismiss" }),
    });
    expect(dismissed.status).toBe(303);
    expect(await pageStatus()).toBe("finished");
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
