import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySessionStore } from "@chealt/harness-store/interface";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { openDurableHarness } from "../index.js";

const cwd = mkdtempSync(join(tmpdir(), "harness-core-"));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

const ABOVE_LIMIT = 260_000;
const BELOW_LIMIT = 240_000;

const textOf = (tokens) => "word".repeat(tokens);

const openHarness = async ({
  contextWindow = 1_000_000,
  settings,
  settingsManager = SettingsManager.inMemory(settings),
  virtual = false,
  ...options
} = {}) => {
  const faux = fauxProvider({ models: [{ id: "physical", contextWindow }] });
  faux.setResponses(Array.from({ length: 10 }, () => fauxAssistantMessage("done")));
  const modelRuntime = await ModelRuntime.create({ modelsPath: null });
  modelRuntime.registerNativeProvider(faux.provider);
  if (virtual) {
    modelRuntime.registerVirtualModel({
      provider: "virtual",
      id: "auto",
      name: "Auto",
      thinkingLevels: ["off"],
      contextWindow: 1_000_000,
      route: () => ({ model: faux.getModel(), thinkingLevel: "off" }),
    });
  }
  const harness = await openDurableHarness({
    cwd,
    agentDir: join(cwd, ".agent"),
    store: new MemorySessionStore(),
    modelRuntime,
    model: virtual ? modelRuntime.getModel("virtual", "auto") : faux.getModel(),
    builtinExtensions: false,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    },
    settingsManager,
    ...options,
  });
  const compactions = [];
  harness.session.subscribe((event) => {
    if (event.type === "compaction_start") {
      compactions.push(event.reason);
    }
  });
  return { harness, faux, compactions };
};

/** The compactions of a session with one earlier turn and a turn of `tokens`. */
const compactionsAt = async (tokens, options) => {
  const { harness, compactions } = await openHarness(options);
  try {
    await harness.prompt("hi");
    await harness.prompt(textOf(tokens));
    return compactions;
  } finally {
    await harness.close();
  }
};

describe("default compaction limit", () => {
  test("compacts a large-window model above 250k tokens", async () => {
    expect(await compactionsAt(ABOVE_LIMIT)).toContain("threshold");
  });

  test("does not compact a large-window model below 250k tokens", async () => {
    expect(await compactionsAt(BELOW_LIMIT)).toEqual([]);
  });

  test("keeps pi's reserve for a smaller window", async () => {
    expect(await compactionsAt(180_000, { contextWindow: 200_000 })).toEqual([]);
    expect(await compactionsAt(190_000, { contextWindow: 200_000 })).toContain("threshold");
  });

  test("compacts between the turns of a run", async () => {
    const { harness, faux, compactions } = await openHarness({
      customTools: [
        {
          name: "big",
          label: "big",
          description: "Returns a lot",
          parameters: { type: "object", properties: {} },
          execute: async () => ({ content: [{ type: "text", text: textOf(ABOVE_LIMIT) }] }),
        },
      ],
    });
    try {
      const compactionsAtRequest = [];
      const reply = (message) => () => {
        compactionsAtRequest.push(compactions.length);
        return message;
      };
      faux.setResponses([
        reply(fauxAssistantMessage(fauxToolCall("big", {}), { stopReason: "toolUse" })),
        ...Array.from({ length: 9 }, () => reply(fauxAssistantMessage("done"))),
      ]);
      await harness.prompt("hi");
      expect(compactionsAtRequest.slice(0, 2)).toEqual([0, 1]);
    } finally {
      await harness.close();
    }
  });

  test.each([
    ["the ordinary reserve", { reserveTokens: 16384 }],
    ["the model's reserve", { modelOverrides: { "faux/physical": { reserveTokens: 16384 } } }],
    ["disabled compaction", { enabled: false }],
  ])("%s in the user's settings wins", async (_name, compaction) => {
    expect(await compactionsAt(ABOVE_LIMIT, { settings: { compaction } })).toEqual([]);
  });

  test("other compaction settings keep the limit", async () => {
    const compaction = {
      keepRecentTokens: 10_000,
      modelOverrides: { "faux/other": { reserveTokens: 16384 } },
    };
    expect(await compactionsAt(ABOVE_LIMIT, { settings: { compaction } })).toContain("threshold");
  });

  test("uses the window of the model a virtual model routes to", async () => {
    expect(await compactionsAt(ABOVE_LIMIT, { virtual: true })).toContain("threshold");
    expect(await compactionsAt(100_000, { virtual: true, contextWindow: 200_000 })).toEqual([]);
    expect(await compactionsAt(190_000, { virtual: true, contextWindow: 200_000 })).toContain(
      "threshold"
    );
  });

  test("sessions can share a settings manager", async () => {
    const settingsManager = SettingsManager.inMemory();
    const small = { settingsManager, contextWindow: 200_000 };
    const results = await Promise.all([
      compactionsAt(ABOVE_LIMIT, { settingsManager }),
      compactionsAt(100_000, small),
    ]);
    expect(results[0]).toContain("threshold");
    expect(results[1]).toEqual([]);
  });
});
