import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { loadHarnessConfig, openDurableHarness } from "../index.js";

const temporaryProject = () => {
  const cwd = mkdtempSync(join(tmpdir(), "harness-config-"));
  const agentDir = join(cwd, ".agent");
  mkdirSync(agentDir);
  mkdirSync(join(cwd, ".pi"));
  return { cwd, agentDir, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
};

const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value));

const setup = async (project) => {
  const faux = fauxProvider({
    models: [{ id: "plain" }, { id: "thinker", reasoning: true }],
  });
  faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
  const modelRuntime = await ModelRuntime.create({ modelsPath: null });
  modelRuntime.registerNativeProvider(faux.provider);
  const provider = faux.getModel().provider;
  const open = (options = {}) =>
    openDurableHarness({
      cwd: project.cwd,
      agentDir: project.agentDir,
      storeDirectory: join(project.cwd, "sessions"),
      modelRuntime,
      builtinExtensions: false,
      resourceLoaderOptions: {
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
      },
      settingsManager: SettingsManager.create(project.cwd, project.agentDir, {
        projectTrusted: false,
      }),
      ...options,
    });
  return { open, provider };
};

describe("loadHarnessConfig", () => {
  test("merges the agent dir config under the project config", () => {
    const project = temporaryProject();
    try {
      writeJson(join(project.agentDir, "harness.json"), {
        model: "a/b",
        thinking: "low",
        branchUpdate: "rebase",
        tools: { deny: ["bash"] },
      });
      writeJson(join(project.cwd, ".pi/harness.json"), { thinking: "high", branchUpdate: false });
      expect(loadHarnessConfig(project)).toEqual({
        model: "a/b",
        thinking: "high",
        branchUpdate: false,
        tools: { deny: ["bash"] },
      });
    } finally {
      project.cleanup();
    }
  });

  test("reads an explicit path and reports bad files", () => {
    const project = temporaryProject();
    try {
      expect(loadHarnessConfig(project)).toEqual({});
      writeJson(join(project.cwd, "custom.json"), { thinking: "loud" });
      expect(() => loadHarnessConfig({ ...project, path: "custom.json" })).toThrow(
        "custom.json: thinking must be one of"
      );
      expect(() => loadHarnessConfig({ ...project, path: "missing.json" })).toThrow(
        "Cannot read harness config"
      );
    } finally {
      project.cleanup();
    }
  });
});

describe("openDurableHarness config", () => {
  test("applies the config file and options, and a resumed session keeps them", async () => {
    const project = temporaryProject();
    try {
      const { open, provider } = await setup(project);
      writeJson(join(project.cwd, ".pi/harness.json"), {
        model: `${provider}/thinker`,
        thinking: "low",
        tools: { allow: ["read", "bash", "grep"] },
      });
      const first = await open({ config: { tools: { deny: ["bash"] }, thinking: "high" } });
      let sessionId;
      try {
        expect(first.getConfig()).toEqual({
          model: `${provider}/thinker`,
          thinking: "high",
          tools: { allow: ["read", "bash", "grep"], deny: ["bash"] },
        });
        expect(first.session.getActiveToolNames().toSorted()).toEqual(["grep", "read"]);
        await first.prompt("hi");
        sessionId = first.sessionId;
      } finally {
        await first.close();
      }

      // The file changes, but the session keeps what it recorded.
      writeJson(join(project.cwd, ".pi/harness.json"), { model: `${provider}/plain` });
      const second = await open({ sessionId });
      try {
        expect(second.getConfig()).toEqual({
          model: `${provider}/thinker`,
          thinking: "high",
          tools: { allow: ["read", "bash", "grep"], deny: ["bash"] },
        });
        expect(second.session.getActiveToolNames().toSorted()).toEqual(["grep", "read"]);
      } finally {
        await second.close();
      }
    } finally {
      project.cleanup();
    }
  });

  test("records a change between turns so the next open restores it", async () => {
    const project = temporaryProject();
    try {
      const { open, provider } = await setup(project);
      const first = await open({ modelId: `${provider}/thinker`, thinkingLevel: "medium" });
      let sessionId;
      try {
        await first.prompt("hi");
        expect(
          await first.configure({ model: `${provider}/plain`, tools: { allow: ["read"] } })
        ).toEqual({ model: `${provider}/plain`, thinking: "off", tools: { allow: ["read"] } });
        expect(first.session.getActiveToolNames()).toEqual(["read"]);
        await first.prompt("again");
        sessionId = first.sessionId;
      } finally {
        await first.close();
      }

      const second = await open({ sessionId });
      try {
        expect(second.getConfig()).toEqual({
          model: `${provider}/plain`,
          thinking: "off",
          tools: { allow: ["read"] },
        });
        // An explicit option overrides the session and is recorded.
        await second.close();
        const third = await open({ sessionId, modelId: `${provider}/thinker` });
        try {
          expect(third.getConfig().model).toBe(`${provider}/thinker`);
        } finally {
          await third.close();
        }
        const fourth = await open({ sessionId });
        try {
          expect(fourth.getConfig().model).toBe(`${provider}/thinker`);
        } finally {
          await fourth.close();
        }
      } catch (error) {
        await second.close();
        throw error;
      }
    } finally {
      project.cleanup();
    }
  });

  test("rejects a thinking level the model does not support", async () => {
    const project = temporaryProject();
    try {
      const { open, provider } = await setup(project);
      await expect(open({ modelId: `${provider}/plain`, thinkingLevel: "high" })).rejects.toThrow(
        `Thinking level "high" is not supported by ${provider}/plain`
      );
      const harness = await open({ modelId: `${provider}/plain` });
      try {
        await expect(harness.configure({ thinking: "max" })).rejects.toThrow("not supported");
        await expect(harness.configure({ thinking: "loud" })).rejects.toThrow(
          "thinking must be one of"
        );
      } finally {
        await harness.close();
      }
    } finally {
      project.cleanup();
    }
  });
});
