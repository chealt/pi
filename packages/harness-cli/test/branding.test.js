import { describe, expect, test } from "bun:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { createBrandingExtension, headerTitle, terminalTitle } from "../src/branding.js";
import { CURRENT_VERSION } from "../src/update-banner.js";

initTheme();

describe("branding", () => {
  test("shows the chealt harness name and package version", () => {
    expect(headerTitle()).toBe(`chealt harness v${CURRENT_VERSION}`);
    expect(terminalTitle("/a/repo")).toBe("chealt harness - repo");
  });

  test("sets the header and title on session start", () => {
    const handlers = {};
    createBrandingExtension({ version: "9.9.9" })({
      on: (event, handler) => (handlers[event] = handler),
    });
    let header;
    let title;
    handlers.session_start(
      {},
      {
        hasUI: true,
        cwd: "/x/proj",
        ui: { setHeader: (factory) => (header = factory), setTitle: (t) => (title = t) },
      }
    );
    expect(title).toBe("chealt harness - proj");
    const theme = { fg: (_color, text) => text };
    const lines = header({}, theme).render(80);
    expect(lines.join("\n")).toContain("chealt harness v9.9.9");
    expect(lines.join("\n")).not.toMatch(/\bpi\b/i);
  });
});
