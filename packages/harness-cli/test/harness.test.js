import { JsonlSessionStore } from "@chealt/harness-store";
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  DEFAULT_SYNC_URL,
  createMemorySyncServer,
  createSyncClient,
  resolveSyncConfig,
  saveSyncCredentials,
} from "@chealt/harness-sync";
import { ONE_SESSION_MESSAGE } from "@chealt/harness-core";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { openDurableHarness, openDurableRuntime } from "../index.js";

const temporaryProject = () => {
  const cwd = mkdtempSync(join(tmpdir(), "harness-project-"));
  const agentDir = join(cwd, ".agent");
  mkdirSync(agentDir);
  return {
    cwd,
    agentDir,
    cleanup: () => rmSync(cwd, { recursive: true, force: true }),
  };
};

const harnessOptions = async ({ cwd, agentDir, faux, responses, databasePath }) => {
  faux.setResponses(responses);
  const modelRuntime = await ModelRuntime.create({ modelsPath: null });
  modelRuntime.registerNativeProvider(faux.provider);
  return {
    cwd,
    agentDir,
    ...(databasePath === undefined ? { storeDirectory: join(cwd, "sessions") } : { databasePath }),
    modelRuntime,
    model: faux.getModel(),
    builtinExtensions: false,
    localUi: false,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    },
    settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted: false }),
  };
};

const lastAssistantText = (sessionManager) => {
  const messages = sessionManager.buildSessionContext().messages;
  const assistant = messages.filter((message) => message.role === "assistant").at(-1);
  return assistant.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
};

describe("openDurableHarness", () => {
  test("answers a prompt and keeps the transcript in the store", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("hello")],
      });
      const harness = await openDurableHarness(options);
      try {
        await harness.prompt("hi");
        expect(lastAssistantText(harness.sessionManager)).toBe("hello");
        expect(harness.store.read(harness.sessionId).length).toBeGreaterThan(1);
      } finally {
        await harness.close();
      }
    } finally {
      project.cleanup();
    }
  });

  test("records the git state after a turn when it changed", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("one"), fauxAssistantMessage("two")],
      });
      const state = {
        remote: "git@github.com:o/r.git",
        branch: "main",
        head: "abc",
        uncommitted: 2,
      };
      const harness = await openDurableHarness({ ...options, readGitState: async () => state });
      try {
        await harness.prompt("first");
        await harness.prompt("second");
        const recorded = harness.store
          .read(harness.sessionId)
          .filter((entry) => entry.customType === "chealt-harness-git-state");
        expect(recorded.map((entry) => entry.data)).toEqual([state]);
      } finally {
        await harness.close();
      }
    } finally {
      project.cleanup();
    }
  });

  test("always lists the rebase-branch skill", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({ ...project, faux, responses: [] });
      const harness = await openDurableHarness(options);
      try {
        const names = harness.session.resourceLoader.getSkills().skills.map((skill) => skill.name);
        expect(names).toEqual(["rebase-branch"]);
      } finally {
        await harness.close();
      }
    } finally {
      project.cleanup();
    }
  });

  test("asks for Simplified Technical English by default and keeps the appended prompt", async () => {
    const project = temporaryProject();
    try {
      writeFileSync(join(project.agentDir, "APPEND_SYSTEM.md"), "Mention the ticket.");
      const options = await harnessOptions({ ...project, faux: fauxProvider(), responses: [] });
      const harness = await openDurableHarness(options);
      try {
        expect(harness.session.systemPrompt).toContain("ASD-STE100");
        expect(harness.session.systemPrompt).toContain("Mention the ticket.");
      } finally {
        await harness.close();
      }
    } finally {
      project.cleanup();
    }
  });

  test("leaves Simplified Technical English out when the config file turns it off", async () => {
    const project = temporaryProject();
    try {
      writeFileSync(join(project.agentDir, "harness.json"), '{ "simplifiedEnglish": false }');
      const options = await harnessOptions({ ...project, faux: fauxProvider(), responses: [] });
      const harness = await openDurableHarness(options);
      try {
        expect(harness.session.systemPrompt).not.toContain("ASD-STE100");
        await expect(harness.configure({ simplifiedEnglish: true })).rejects.toThrow(
          "when the harness opens"
        );
      } finally {
        await harness.close();
      }
    } finally {
      project.cleanup();
    }
  });

  test("subscribes a logger to the session and closes it", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("hello")],
      });
      const events = [];
      const logs = [];
      const logger = {
        log: (message) => logs.push(message),
        event: (event) => events.push(event),
        end: () => logs.push("ended"),
      };
      const harness = await openDurableHarness({ ...options, logger });
      try {
        await harness.prompt("hi");
      } finally {
        await harness.close();
      }

      expect(logs[0]).toStartWith("opening session ");
      expect(logs).toContain("ended");
      expect(events.some((event) => event.type === "agent_start")).toBe(true);
      expect(events.some((event) => event.type === "message_update")).toBe(true);
    } finally {
      project.cleanup();
    }
  });

  test("reopens a session with its transcript", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("hello")],
      });
      const first = await openDurableHarness(options);
      await first.prompt("hi");
      const sessionId = first.sessionId;
      const entryCount = first.sessionManager.getEntryCount();
      await first.close();

      const reopened = await openDurableHarness({ ...options, sessionId });
      try {
        expect(reopened.sessionId).toBe(sessionId);
        expect(reopened.sessionManager.getEntryCount()).toBe(entryCount);
        expect(lastAssistantText(reopened.sessionManager)).toBe("hello");
      } finally {
        await reopened.close();
      }
    } finally {
      project.cleanup();
    }
  });

  test("keeps a session in SQLite and reopens it", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const databasePath = join(project.cwd, "harness.sqlite");
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("hello")],
        databasePath,
      });
      const first = await openDurableHarness(options);
      await first.prompt("hi");
      const sessionId = first.sessionId;
      await first.close();

      const reopened = await openDurableHarness({ ...options, sessionId });
      try {
        expect(reopened.store.path).toBe(databasePath);
        expect(lastAssistantText(reopened.sessionManager)).toBe("hello");
      } finally {
        await reopened.close();
      }
    } finally {
      project.cleanup();
    }
  });

  test("repairs an interrupted tool call and continues the run", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("done")],
      });
      const first = await openDurableHarness(options);
      first.sessionManager.appendMessage({
        role: "user",
        content: [{ type: "text", text: "read the file" }],
        timestamp: Date.now(),
      });
      first.sessionManager.appendMessage(
        fauxAssistantMessage(fauxToolCall("read", { path: "README.md" }), {
          stopReason: "toolUse",
        })
      );
      const sessionId = first.sessionId;
      await first.close();

      const reopened = await openDurableHarness({ ...options, sessionId });
      try {
        const result = await reopened.resume();

        expect(result.resumed).toBe(true);
        expect(result.repaired).toHaveLength(1);
        expect(result.repaired[0].toolName).toBe("read");
        const results = reopened.sessionManager
          .getBranch()
          .filter((entry) => entry.type === "message")
          .map((entry) => entry.message)
          .filter((message) => message.role === "toolResult");
        expect(results).toHaveLength(1);
        expect(results[0].isError).toBe(true);
        expect(lastAssistantText(reopened.sessionManager)).toBe("done");
      } finally {
        await reopened.close();
      }
    } finally {
      project.cleanup();
    }
  });

  test("does not resume a finished session", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("hello")],
      });
      const harness = await openDurableHarness(options);
      try {
        await harness.prompt("hi");
        const result = await harness.resume();
        expect(result.resumed).toBe(false);
        expect(result.repaired).toEqual([]);
      } finally {
        await harness.close();
      }
    } finally {
      project.cleanup();
    }
  });
});

describe("sync", () => {
  const syncFetch = (server) => (url, init) => server.fetch(new Request(url, init));

  test("pushes the session to the sync server after a prompt", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("hi")],
      });
      const server = createMemorySyncServer({ token: "secret" });
      const sync = createSyncClient({
        url: "https://sync.test",
        token: "secret",
        origin: { runtime: "local", host: "test" },
        fetch: syncFetch(server),
      });
      const harness = await openDurableHarness({ ...options, sync });
      await harness.prompt("hello");
      const local = harness.store.read(harness.sessionId);
      const { sequence } = await sync.status(harness.sessionId);
      expect(sequence).toBe(local.length);
      await harness.close();
    } finally {
      project.cleanup();
    }
  });

  test("pushes the session as active during a run", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [
          fauxAssistantMessage(fauxToolCall("ls", { path: "." }), { stopReason: "toolUse" }),
          fauxAssistantMessage("done"),
        ],
      });
      const server = createMemorySyncServer({ token: "secret" });
      const statuses = [];
      const sync = createSyncClient({
        url: "https://sync.test",
        token: "secret",
        origin: { runtime: "local", host: "test" },
        fetch: async (url, init) => {
          if (init?.method === "POST") {
            statuses.push(JSON.parse(init.body).metadata?.status);
          }
          return server.fetch(new Request(url, init));
        },
      });
      const harness = await openDurableHarness({ ...options, sync });
      try {
        await harness.prompt("list the files");
      } finally {
        await harness.close();
      }
      // Before the run ended, the server heard it was running; then idle.
      expect(statuses).toContain("active");
      expect(statuses.at(-1)).toBe("idle");
    } finally {
      project.cleanup();
    }
  });

  test("pushes the session as active before the first turn's reply", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("done")],
      });
      const server = createMemorySyncServer({ token: "secret" });
      const statuses = [];
      const sync = createSyncClient({
        url: "https://sync.test",
        token: "secret",
        origin: { runtime: "local", host: "test" },
        fetch: async (url, init) => {
          if (init?.method === "POST") {
            statuses.push(JSON.parse(init.body).metadata?.status);
          }
          return server.fetch(new Request(url, init));
        },
      });
      const harness = await openDurableHarness({ ...options, sync });
      try {
        await harness.prompt("hello");
      } finally {
        await harness.close();
      }
      expect(statuses).toContain("active");
      expect(statuses.at(-1)).toBe("idle");
    } finally {
      project.cleanup();
    }
  });

  test("streams the run's agent events to the sync server", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [
          fauxAssistantMessage(fauxToolCall("ls", { path: "." }), { stopReason: "toolUse" }),
          fauxAssistantMessage("all done"),
        ],
      });
      const server = createMemorySyncServer({ token: "secret" });
      const sync = createSyncClient({
        url: "https://sync.test",
        token: "secret",
        origin: { runtime: "local", host: "test" },
        fetch: syncFetch(server),
      });
      const harness = await openDurableHarness({ ...options, sync });
      try {
        await harness.prompt("list the files");
        const events = server.agentEvents.get(harness.sessionId) ?? [];
        const text = events
          .filter((event) => event.assistantMessageEvent?.type === "text_delta")
          .map((event) => event.assistantMessageEvent.delta)
          .join("");
        expect(text).toBe("all done");
        expect(events.some((event) => event.type === "message_end")).toBe(true);
        expect(events.at(-1)).toEqual({ type: "agent_end" });
      } finally {
        await harness.close();
      }
    } finally {
      project.cleanup();
    }
  });

  test("marks the session idle when it closes mid-turn", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("hi")],
      });
      const server = createMemorySyncServer({ token: "secret" });
      const sync = createSyncClient({
        url: "https://sync.test",
        token: "secret",
        origin: { runtime: "local", host: "test" },
        fetch: syncFetch(server),
      });
      const harness = await openDurableHarness({ ...options, sync });
      harness.sessionManager.appendMessage({
        role: "user",
        content: [{ type: "text", text: "read the file" }],
        timestamp: Date.now(),
      });
      harness.sessionManager.appendMessage(
        fauxAssistantMessage(fauxToolCall("read", { path: "README.md" }), {
          stopReason: "toolUse",
        })
      );
      const { sessionId } = harness;
      await harness.close();
      const { metadata } = await sync.status(sessionId);
      expect(metadata.status).toBe("idle");
    } finally {
      project.cleanup();
    }
  });

  test("a failing sync server never fails the run", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("hi")],
      });
      const logged = [];
      const sync = createSyncClient({
        url: "https://sync.test",
        token: "secret",
        origin: { runtime: "local" },
        fetch: async () => {
          throw new Error("offline");
        },
      });
      const harness = await openDurableHarness({
        ...options,
        sync,
        logger: { log: (line) => logged.push(line) },
      });
      await harness.prompt("hello");
      await harness.close();
      expect(logged.some((line) => line.startsWith("sync failed"))).toBe(true);
    } finally {
      project.cleanup();
    }
  });

  test("sends nothing until this machine is signed in", async () => {
    const project = temporaryProject();
    try {
      expect(resolveSyncConfig({ agentDir: project.agentDir, env: {} })).toBeUndefined();
      expect(
        resolveSyncConfig({
          agentDir: project.agentDir,
          env: { CHEALT_SYNC_URL: "https://sync.test", CHEALT_SYNC_TOKEN: "t", CHEALT_SYNC: "off" },
        })
      ).toBeUndefined();
      expect(
        resolveSyncConfig({
          agentDir: project.agentDir,
          env: { CHEALT_SYNC_URL: "https://sync.test", CHEALT_SYNC_TOKEN: "t" },
        })
      ).toEqual({ url: "https://sync.test", token: "t" });

      // The default server, once signed in; CI needs CHEALT_SYNC_TOKEN.
      saveSyncCredentials(project.agentDir, { url: DEFAULT_SYNC_URL, token: "stored" });
      expect(resolveSyncConfig({ agentDir: project.agentDir, env: {} })).toEqual({
        url: DEFAULT_SYNC_URL,
        token: "stored",
      });
      expect(
        resolveSyncConfig({
          agentDir: join(project.cwd, "elsewhere"),
          env: { GITHUB_ACTIONS: "true", CHEALT_SYNC_URL: "https://sync.test" },
        })
      ).toBeUndefined();
    } finally {
      project.cleanup();
    }
  });

  test("switches on and off while running, catching up when switched on", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("one"), fauxAssistantMessage("two")],
      });
      const server = createMemorySyncServer({ token: "secret" });
      const sync = createSyncClient({
        url: "https://sync.test",
        token: "secret",
        origin: { runtime: "local", host: "test" },
        fetch: syncFetch(server),
      });
      const harness = await openDurableHarness({ ...options, sync });
      expect(harness.syncState()).toMatchObject({ enabled: true, signedIn: true });
      await harness.setSync(false);
      await harness.prompt("first");
      expect(await sync.status(harness.sessionId)).toBeUndefined();

      await harness.setSync(true);
      const local = harness.store.read(harness.sessionId);
      expect((await sync.status(harness.sessionId)).sequence).toBe(local.length);
      await harness.close();
    } finally {
      project.cleanup();
    }
  });

  test("--no-sync starts with sync off, and signing in later needs no restart", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("hi")],
      });
      const off = await openDurableHarness({ ...options, sync: false });
      expect(off.syncState()).toEqual({
        enabled: false,
        url: DEFAULT_SYNC_URL,
        signedIn: false,
      });
      await off.close();

      const harness = await openDurableHarness(options);
      expect(harness.syncState()).toEqual({
        enabled: true,
        url: DEFAULT_SYNC_URL,
        signedIn: false,
      });
      saveSyncCredentials(project.agentDir, { url: DEFAULT_SYNC_URL, token: "stored" });
      expect(harness.syncState().signedIn).toBe(true);
      await harness.setSync(false);
      await harness.close();
    } finally {
      project.cleanup();
    }
  });
});

describe("openDurableRuntime", () => {
  const syncFetch = (server) => (url, init) => server.fetch(new Request(url, init));
  /** A UI context that records what the extensions show, like pi's TUI binds. */
  const recordingUi = () => {
    const shown = { status: new Map(), notices: [], widgets: new Map() };
    const theme = { fg: (_color, text) => text, bold: (text) => text };
    return {
      shown,
      uiContext: {
        theme,
        setStatus: (key, text) => shown.status.set(key, text),
        notify: (message, type) => shown.notices.push({ message, type }),
        setWidget: (key, content) => shown.widgets.set(key, content),
      },
    };
  };

  test("runs the durable session in a pi runtime, with sync in the status bar", async () => {
    const project = temporaryProject();
    const previous = process.env.CHEALT_UI_URL;
    process.env.CHEALT_UI_URL = "https://ui.test/";
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("hi")],
      });
      const server = createMemorySyncServer({ token: "secret" });
      const sync = createSyncClient({
        url: "https://sync.test",
        token: "secret",
        origin: { runtime: "local", host: "test" },
        fetch: syncFetch(server),
      });
      const { runtime, harness } = await openDurableRuntime({ ...options, sync });
      expect(runtime.session).toBe(harness.session);
      const { shown, uiContext } = recordingUi();
      await runtime.session.bindExtensions({ uiContext, mode: "tui" });
      const visible = (text) => stripTerminalSequences(text);
      expect(visible(shown.status.get("harness-sync"))).toBe("UI · ✓");
      expect(visible(shown.status.get("harness-auth"))).toBe("●");

      await runtime.session.prompt("hello");
      const local = harness.store.read(harness.sessionId);
      expect((await sync.status(harness.sessionId)).sequence).toBe(local.length);
      const status = shown.status.get("harness-sync");
      expect(visible(status)).toBe("UI · ✓");
      expect(status).toContain(`https://ui.test/sessions/${harness.sessionId}`);

      await harness.setSync(false);
      expect(shown.status.get("harness-sync")).toBe("⊘");
      // Signed in stays visible with sync off.
      expect(visible(shown.status.get("harness-auth"))).toBe("●");
      await runtime.dispose();
    } finally {
      if (previous === undefined) {
        delete process.env.CHEALT_UI_URL;
      } else {
        process.env.CHEALT_UI_URL = previous;
      }
      project.cleanup();
    }
  });

  test("shows when this machine is not signed in", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({ ...project, faux, responses: [] });
      const { runtime } = await openDurableRuntime({
        ...options,
        localUi: async () => ({ url: "http://127.0.0.1:5000/", close: async () => {} }),
      });
      const { shown, uiContext } = recordingUi();
      await runtime.session.bindExtensions({ uiContext, mode: "tui" });
      expect(stripTerminalSequences(shown.status.get("harness-auth"))).toBe("○");
      await Bun.sleep(0);
      expect(stripTerminalSequences(shown.status.get("harness-sync"))).toBe("UI (local) · !");
      await runtime.dispose();
    } finally {
      project.cleanup();
    }
  });

  test("runs the web UI locally while not syncing to the cloud", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({ ...project, faux, responses: [] });
      let starts = 0;
      let closes = 0;
      const localUi = async () => {
        starts += 1;
        return { url: "http://127.0.0.1:5000/", close: async () => (closes += 1) };
      };
      const server = createMemorySyncServer({ token: "secret" });
      const sync = createSyncClient({
        url: "https://sync.test",
        token: "secret",
        origin: { runtime: "local", host: "test" },
        fetch: syncFetch(server),
      });
      const { runtime, harness } = await openDurableRuntime({
        ...options,
        sync,
        configDefaults: {},
        localUi,
      });
      const { shown, uiContext } = recordingUi();
      await runtime.session.bindExtensions({ uiContext, mode: "tui" });
      // Signed in with sync on: the cloud UI, no local one.
      expect(starts).toBe(0);

      await harness.setSync(false);
      await Bun.sleep(0);
      const local = `http://127.0.0.1:5000/sessions/${harness.sessionId}`;
      expect(starts).toBe(1);
      expect(stripTerminalSequences(shown.status.get("harness-sync"))).toBe("UI (local) · ⊘");
      expect(shown.status.get("harness-sync")).toContain(local);
      expect(harness.syncState().localUrl).toBe(local);

      await harness.setSync(true);
      await Bun.sleep(0);
      expect(closes).toBe(1);
      expect(harness.syncState().localUrl).toBeUndefined();
      // Signed in with sync on: the cloud link, not the local one.
      expect(stripTerminalSequences(shown.status.get("harness-sync"))).toBe("✓");
      expect(shown.status.get("harness-sync")).not.toContain("local");

      await harness.setSync(false);
      await Bun.sleep(0);
      expect(starts).toBe(2);
      await runtime.dispose();
      expect(closes).toBe(2);
    } finally {
      project.cleanup();
    }
  });

  test("keeps the local web UI running when a new session replaces the current one", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({ ...project, faux, responses: [] });
      let starts = 0;
      let closes = 0;
      const localUi = async () => {
        starts += 1;
        return { url: "http://127.0.0.1:5000/", close: async () => (closes += 1) };
      };
      const { runtime, harness } = await openDurableRuntime({
        ...options,
        sync: false,
        localUi,
      });
      const { shown, uiContext } = recordingUi();
      await runtime.session.bindExtensions({ uiContext, mode: "tui" });
      await Bun.sleep(0);
      expect(starts).toBe(1);
      const first = runtime.session.sessionManager.getSessionId();

      expect(await runtime.newSession()).toEqual({ cancelled: false });
      await runtime.session.bindExtensions({ uiContext, mode: "tui" });
      await Bun.sleep(0);
      const second = runtime.session.sessionManager.getSessionId();
      expect(starts).toBe(1);
      expect(closes).toBe(0);
      expect(harness.syncState().localUrl).toBe(`http://127.0.0.1:5000/sessions/${second}`);
      expect(shown.status.get("harness-sync")).toContain(`sessions/${second}`);
      // The first session's open tabs follow to the second (live.js).
      expect(new JsonlSessionStore(options.storeDirectory).read(first)?.at(-1)).toMatchObject({
        type: "custom",
        customType: "harness-next-session",
        data: { sessionId: second },
      });

      await runtime.dispose();
      expect(closes).toBe(1);
    } finally {
      project.cleanup();
    }
  });

  test("pushes the new session before open cloud tabs follow the link", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({ ...project, faux, responses: [] });
      const server = createMemorySyncServer({ token: "secret" });
      const sync = createSyncClient({
        url: "https://sync.test",
        token: "secret",
        origin: { runtime: "local", host: "test" },
        fetch: syncFetch(server),
      });
      const { runtime } = await openDurableRuntime({ ...options, sync });
      const { uiContext } = recordingUi();
      await runtime.session.bindExtensions({ uiContext, mode: "tui" });
      const first = runtime.session.sessionManager.getSessionId();

      expect(await runtime.newSession()).toEqual({ cancelled: false });
      await runtime.session.bindExtensions({ uiContext, mode: "tui" });
      const second = runtime.session.sessionManager.getSessionId();
      // The tab follows as soon as the replaced session's link is pushed, so
      // the next session has to be on the server by then.
      expect(server.sessions.get(first)?.entries.at(-1)).toMatchObject({
        type: "custom",
        customType: "harness-next-session",
        data: { sessionId: second },
      });
      expect(server.sessions.has(second)).toBe(true);

      await runtime.dispose();
    } finally {
      project.cleanup();
    }
  });

  test("/new opens a new durable session in the same store", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({
        ...project,
        faux,
        responses: [fauxAssistantMessage("first"), fauxAssistantMessage("second")],
      });
      const { runtime, harness } = await openDurableRuntime({ ...options, sync: false });
      const { uiContext } = recordingUi();
      await runtime.session.bindExtensions({ uiContext, mode: "tui" });
      await runtime.session.prompt("one");
      const first = harness.sessionId;

      expect(await runtime.newSession()).toEqual({ cancelled: false });
      const second = runtime.session.sessionManager.getSessionId();
      expect(second).not.toBe(first);
      expect(runtime.session).not.toBe(harness.session);
      expect(runtime.session.messages).toEqual([]);

      await runtime.session.prompt("two");
      const stored = harness.store.read(second);
      expect(stored[0]).toMatchObject({ type: "session", id: second });
      expect(stored.some((entry) => entry.message?.role === "user")).toBe(true);
      // The first session is untouched.
      expect(harness.store.read(first).length).toBeGreaterThan(1);
      await runtime.dispose();
    } finally {
      project.cleanup();
    }
  });

  test("creates store extensions once from the prepared store", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({ ...project, faux, responses: [] });
      const stores = [];
      const { runtime, harness } = await openDurableRuntime({
        ...options,
        sync: false,
        storeExtensionFactories: [
          (store) => {
            stores.push(store);
            return { name: "store-extension-test", factory: () => {} };
          },
        ],
      });
      try {
        expect(stores).toHaveLength(1);
        expect(stores[0].read(harness.sessionId)?.[0]).toMatchObject({
          type: "session",
          id: harness.sessionId,
        });
      } finally {
        await runtime.dispose();
      }
    } finally {
      project.cleanup();
    }
  });

  test("refuses switching to other sessions, keeping the durable session", async () => {
    const project = temporaryProject();
    try {
      const faux = fauxProvider();
      const options = await harnessOptions({ ...project, faux, responses: [] });
      const { runtime, harness } = await openDurableRuntime({ ...options, sync: false });
      const { shown, uiContext } = recordingUi();
      await runtime.session.bindExtensions({ uiContext, mode: "tui" });

      expect(await runtime.switchSession(join(project.cwd, "other.jsonl"))).toEqual({
        cancelled: true,
      });
      expect(runtime.session).toBe(harness.session);
      expect(shown.notices.map(({ message }) => message)).toEqual([ONE_SESSION_MESSAGE]);
      await runtime.dispose();
    } finally {
      project.cleanup();
    }
  });
});
