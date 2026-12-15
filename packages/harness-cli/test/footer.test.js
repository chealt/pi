import { describe, expect, test } from "bun:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { createFooter, createFooterExtension } from "../src/footer.js";
import { STATUS } from "../src/update-banner.js";
import { UPGRADE_STATUS } from "../src/upgrade.js";

initTheme("dark");

const session = {
  state: { model: undefined, thinkingLevel: "off" },
  model: undefined,
  autoCompactionEnabled: true,
  getContextUsage: () => undefined,
  sessionManager: {
    getEntryCount: () => 0,
    getSessionId: () => "s1",
    getLeafId: () => null,
    getEntries: () => [],
    getCwd: () => "/work/project",
    getSessionName: () => undefined,
  },
};

const footerData = (statuses) => ({
  getGitBranch: () => "feat/footer",
  getAvailableProviderCount: () => 1,
  getExtensionStatuses: () => new Map(statuses),
  onBranchChange: () => () => {},
});
const theme = { fg: (_color, text) => text };
const tui = { requestRender: () => {} };
// oxlint-disable-next-line no-control-regex
const plain = (lines) => lines.join("\n").replaceAll(/\u001B\[[0-9;]*m/g, "");

describe("createFooter", () => {
  test("renders the branch, the statuses and the update notice", () => {
    const footer = createFooter({
      getSession: () => session,
      tui,
      theme,
      footerData: footerData([
        ["sync", "synced"],
        [STATUS, "v1.9.1 → 1.10.0 · /upgrade"],
      ]),
    });
    const lines = footer.render(120);
    const text = plain(lines);
    expect(text).toContain("feat/footer");
    expect(text).toContain("synced");
    expect(plain(lines.slice(-1))).toBe("v1.9.1 → 1.10.0 · /upgrade");
    // The notice is on its own line only, not among the built-in statuses.
    expect(text.split("v1.9.1").length).toBe(2);
  });

  test("without the notice, renders the built-in footer only", () => {
    const footer = createFooter({
      getSession: () => session,
      tui,
      theme,
      footerData: footerData([]),
    });
    expect(plain(footer.render(120))).not.toContain("/upgrade");
  });

  test("while upgrading, shows the indicator in place of the notice", () => {
    const footer = createFooter({
      getSession: () => session,
      tui,
      theme,
      footerData: footerData([
        [STATUS, "v1.9.1 → 1.10.0 · /upgrade"],
        [UPGRADE_STATUS, "Upgrading @chealt/harness-cli…"],
      ]),
    });
    const lines = footer.render(120);
    expect(plain(lines.slice(-1))).toBe("Upgrading @chealt/harness-cli…");
    expect(plain(lines)).not.toContain("/upgrade");
    expect(plain(lines).split("Upgrading").length).toBe(2);
  });
});

describe("createFooterExtension", () => {
  test("sets the footer on session start", () => {
    const handlers = {};
    createFooterExtension({ getSession: () => session })({
      on: (event, handler) => (handlers[event] = handler),
    });
    let factory;
    handlers.session_start({}, { hasUI: true, ui: { setFooter: (f) => (factory = f) } });
    const footer = factory(tui, theme, footerData([[STATUS, "v1.9.1"]]));
    expect(plain(footer.render(120).slice(-1))).toBe("v1.9.1");
  });
});
