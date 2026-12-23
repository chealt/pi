import { describe, expect, mock, test } from "bun:test";
import {
  CHANGELOG_URL,
  changesBetween,
  fetchChangelog,
  formatChanges,
  parseChangelog,
  showChanges,
} from "../src/changes.js";

const changelog = `# [@chealt/harness-cli-v1.23.0](https://example.com) (2026-12-23)


### Features

* add a thing ([#462](https://example.com/462)) ([6bd1124](https://example.com/6bd1124))


# [@chealt/harness-cli-v1.22.0](https://example.com) (2026-12-22)


### Bug Fixes

* fix a thing ([#461](https://example.com/461))
`;

const context = () => ({ ui: { notify: mock() } });

describe("parseChangelog", () => {
  test("parses each release entry", () => {
    const entries = parseChangelog(changelog);
    expect(entries.map((entry) => entry.version)).toEqual(["1.23.0", "1.22.0"]);
    expect(entries[0].content).toContain("add a thing");
    expect(entries[0].content).not.toContain("fix a thing");
  });
});

describe("changesBetween", () => {
  test("keeps releases newer than installed up to latest", () => {
    const entries = parseChangelog(`${changelog}\n# [@chealt/harness-cli-v1.24.0](x)\n* future\n`);
    expect(changesBetween(entries, "1.21.0", "1.23.0").map((entry) => entry.version)).toEqual([
      "1.23.0",
      "1.22.0",
    ]);
  });
});

describe("formatChanges", () => {
  test("renders the versions and plain entries", () => {
    const entries = changesBetween(parseChangelog(changelog), "1.21.0", "1.23.0");
    const text = formatChanges(entries, { currentVersion: "1.21.0", latest: "1.23.0" });
    expect(text).toContain("v1.21.0 to v1.23.0");
    expect(text).toContain("v1.23.0");
    expect(text).toContain("Features");
    expect(text).toContain("add a thing (#462)");
    expect(text).not.toContain("https://example.com");
    expect(text).not.toContain("###");
  });
});

describe("fetchChangelog", () => {
  test("reads the changelog and survives errors", async () => {
    const ok = async () => ({ ok: true, text: async () => changelog });
    expect(await fetchChangelog({ fetchImpl: ok })).toBe(changelog);
    expect(await fetchChangelog({ fetchImpl: async () => ({ ok: false }) })).toBeUndefined();
    expect(
      await fetchChangelog({
        fetchImpl: async () => {
          throw new Error("offline");
        },
      })
    ).toBeUndefined();
  });
});

describe("showChanges", () => {
  test("lists changes between the installed and latest version", async () => {
    const ctx = context();
    await showChanges(ctx, {
      currentVersion: "1.21.0",
      fetchLatest: async () => "1.23.0",
      fetchLog: async () => changelog,
    });
    const [message, type] = ctx.ui.notify.mock.calls[0];
    expect(type).toBe("info");
    expect(message).toContain("v1.21.0 to v1.23.0");
    expect(message).toContain("add a thing (#462)");
    expect(message).toContain("fix a thing (#461)");
  });

  test("says when the CLI is already up to date", async () => {
    const ctx = context();
    await showChanges(ctx, {
      currentVersion: "1.23.0",
      fetchLatest: async () => "1.23.0",
      fetchLog: async () => {
        throw new Error("should not fetch");
      },
    });
    expect(ctx.ui.notify).toHaveBeenCalledWith(
      "Already on the latest @chealt/harness-cli (v1.23.0)",
      "info"
    );
  });

  test("reports when npm or the changelog cannot be fetched", async () => {
    const noVersion = context();
    await showChanges(noVersion, {
      currentVersion: "1.21.0",
      fetchLatest: async () => undefined,
    });
    expect(noVersion.ui.notify.mock.calls[0][1]).toBe("error");

    const noLog = context();
    await showChanges(noLog, {
      currentVersion: "1.21.0",
      fetchLatest: async () => "1.23.0",
      fetchLog: async () => undefined,
    });
    expect(noLog.ui.notify).toHaveBeenCalledWith(
      "Could not fetch the @chealt/harness-cli changelog",
      "error"
    );
  });

  test("points at the changelog when the latest release has no entry", async () => {
    const ctx = context();
    await showChanges(ctx, {
      currentVersion: "1.23.0",
      fetchLatest: async () => "1.24.0",
      fetchLog: async () => changelog,
    });
    const [message, type] = ctx.ui.notify.mock.calls[0];
    expect(type).toBe("warning");
    expect(message).toContain(CHANGELOG_URL);
  });
});
