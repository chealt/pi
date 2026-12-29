import { describe, expect, test } from "bun:test";
import {
  RUNNER_STATUS_LABELS,
  continuation,
  continueWarning,
  groupRunners,
  originRunner,
  runnerFromForm,
  runnerPresence,
  runnerStatus,
  runnerTarget,
  runnerToken,
  sortRunners,
} from "../src/lib/runners.js";

describe("runnerStatus", () => {
  test("an available runner is Available, an unavailable one Disabled", () => {
    expect(RUNNER_STATUS_LABELS[runnerStatus({ available: true })]).toBe("Available");
    expect(RUNNER_STATUS_LABELS[runnerStatus({ available: false })]).toBe("Disabled");
  });
});

describe("runnerTarget", () => {
  test("names where each kind runs", () => {
    expect(runnerTarget({ kind: "device", config: { tokenId: "t" }, host: "ada-mac" })).toBe(
      "ada-mac"
    );
    expect(
      runnerTarget({ kind: "github", config: { repository: "chealt/pi", workflow: "run.yml" } })
    ).toBe("chealt/pi · run.yml");
    expect(
      runnerTarget({
        kind: "bitbucket",
        config: { workspace: "acme", repository: "app", pipeline: "harness", ref: "main" },
      })
    ).toBe("acme/app · harness on main");
    expect(
      runnerTarget({ kind: "cloudflare", config: { url: "https://runner.example.workers.dev/" } })
    ).toBe("runner.example.workers.dev");
  });

  test("says nothing when the config doesn't", () => {
    expect(runnerTarget({ kind: "device", config: { tokenId: "t" } })).toBeUndefined();
    expect(runnerTarget({ kind: "github", config: { repository: "chealt/pi" } })).toBeUndefined();
    expect(runnerTarget({ kind: "bitbucket", config: { repository: "app" } })).toBeUndefined();
    expect(runnerTarget({ kind: "other", config: {} })).toBeUndefined();
  });
});

describe("runnerPresence", () => {
  test("tells when a device was last seen", () => {
    expect(runnerPresence({ lastSeenAt: "2026-01-01T09:00:00Z" })).toBe(
      "Last seen 1 Jan 2026, 09:00"
    );
  });

  test("says nothing without a valid time", () => {
    expect(runnerPresence({})).toBeUndefined();
    expect(runnerPresence({ lastSeenAt: "soon" })).toBeUndefined();
  });
});

describe("sortRunners", () => {
  test("lists devices first, then by kind and label", () => {
    const runners = [
      { kind: "cloudflare", label: "Edge" },
      { kind: "device", label: "Work laptop" },
      { kind: "github", label: "CI" },
      { kind: "device", label: "Home desktop" },
    ];
    expect(sortRunners(runners).map((runner) => runner.label)).toEqual([
      "Home desktop",
      "Work laptop",
      "CI",
      "Edge",
    ]);
  });
});

describe("runnerFromForm", () => {
  const form = (entries) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(entries)) {
      data.set(name, value);
    }
    return data;
  };

  test("takes the kind's config, without blank fields", () => {
    expect(
      runnerFromForm(
        form({
          kind: "github",
          label: " CI ",
          repository: "chealt/pi",
          workflow: "run.yml",
          ref: "",
          url: "https://ignored.example",
          secret: "ghp",
        })
      )
    ).toEqual({
      kind: "github",
      label: "CI",
      config: { repository: "chealt/pi", workflow: "run.yml" },
      secret: "ghp",
    });
  });

  test("a GitHub runner on the user's connection has no token", () => {
    expect(
      runnerFromForm(
        form({ kind: "github", label: "CI", repository: "chealt/pi", connection: "app" })
      )
    ).toEqual({
      kind: "github",
      label: "CI",
      config: { repository: "chealt/pi" },
      connection: "app",
    });
    expect(
      runnerFromForm(form({ kind: "github", label: "CI", connection: "app", setup: "on" }))
    ).toMatchObject({ connection: "app", setup: true });
    expect(runnerToken({ connection: "app" })).toBe("Uses your GitHub connection");
  });

  test("a Cloudflare runner is its Worker URL and token", () => {
    expect(
      runnerFromForm(
        form({ kind: "cloudflare", label: "Edge", url: "https://r.example", secret: "t" })
      )
    ).toEqual({
      kind: "cloudflare",
      label: "Edge",
      config: { url: "https://r.example" },
      secret: "t",
    });
  });

  test("an unknown kind has no config, for harness-cloud to refuse", () => {
    expect(runnerFromForm(form({ kind: "other", label: "X" })).config).toEqual({});
    expect(runnerFromForm(form({ kind: "toString", label: "X" })).config).toEqual({});
    expect(runnerFromForm(form({ kind: "__proto__", label: "X" })).config).toEqual({});
  });
});

describe("originRunner", () => {
  const runners = [
    { id: "laptop", kind: "device", config: { tokenId: "tok-1" } },
    { id: "gh", kind: "github", config: { repository: "chealt/pi", workflow: "run.yml" } },
    { id: "bb", kind: "bitbucket", config: { workspace: "acme", repository: "app" } },
    { id: "cf", kind: "cloudflare", config: { url: "https://r.example" } },
  ];
  const origin = (session) => originRunner(runners, session)?.id;

  test("a device's session continues on that device", () => {
    expect(origin({ origin: { runtime: "local" }, tokenId: "tok-1" })).toBe("laptop");
    expect(origin({ tokenId: "tok-1" })).toBe("laptop");
  });

  test("a CI session continues on its repository's runner", () => {
    expect(origin({ origin: { runtime: "github-actions", repo: "chealt/pi" } })).toBe("gh");
    expect(origin({ origin: { runtime: "bitbucket-pipelines", repo: "acme/app" } })).toBe("bb");
    expect(origin({ origin: { runtime: "cloudflare" } })).toBe("cf");
  });

  test("no runner for another device, repository or a local harness's session", () => {
    expect(origin({ tokenId: "tok-2" })).toBeUndefined();
    expect(origin({ origin: { runtime: "github-actions", repo: "other/repo" } })).toBeUndefined();
    expect(origin({ tokenId: null })).toBeUndefined();
    expect(origin({})).toBeUndefined();
  });
});

describe("continuation", () => {
  const runners = [{ id: "gh", label: "CI runner" }];

  test("an open job holds the session", () => {
    expect(continuation([{ runnerId: "gh", state: "running" }], runners)).toEqual({
      open: true,
      text: "Continuing on CI runner: running.",
    });
  });

  test("the latest finished job, with its error", () => {
    expect(
      continuation(
        [
          { runnerId: "gone", state: "failed", error: "dispatch refused" },
          { runnerId: "gh", state: "done" },
        ],
        runners
      )
    ).toEqual({
      open: false,
      text: "Last continued on a removed runner: failed (dispatch refused).",
    });
  });

  test("nothing without jobs", () => {
    expect(continuation([], runners)).toBeUndefined();
  });
});

describe("runnerToken", () => {
  test("says the token's last characters and when it expires, as far as known", () => {
    const secretExpiresAt = "2026-02-01T09:00:00Z";
    expect(runnerToken({})).toBeUndefined();
    expect(runnerToken({ secretHint: "wxyz" })).toBe("Access token ending in wxyz");
    expect(runnerToken({ secretHint: "wxyz", secretExpiresAt })).toMatch(
      /^Access token ending in wxyz, expires 1 Feb 2026/
    );
    expect(runnerToken({ secretExpiresAt })).toMatch(/^Access token expires 1 Feb 2026/);
  });
});

describe("continueWarning", () => {
  test("is the runners' warning once, and says when it is an estimate", () => {
    const warning = { source: "git", message: "2 uncommitted files won't be carried over." };
    expect(continueWarning([{}, { warning }, { warning }])).toBe(warning.message);
    expect(continueWarning([{ warning: { ...warning, source: "transcript" } }])).toBe(
      `Estimated: ${warning.message}`
    );
    expect(continueWarning([{}])).toBeUndefined();
  });
});

describe("groupRunners", () => {
  test("groups the runners by kind, devices first", () => {
    const groups = groupRunners([
      { kind: "github", label: "CI" },
      { kind: "device", label: "Mac" },
      { kind: "device", label: "Box" },
    ]);
    expect(groups.map(({ label, runners }) => [label, runners.map((r) => r.label)])).toEqual([
      ["Device", ["Box", "Mac"]],
      ["GitHub Actions", ["CI"]],
    ]);
  });
});
