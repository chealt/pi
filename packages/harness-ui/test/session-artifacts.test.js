import { describe, expect, test } from "bun:test";
import { sessionArtifacts, sessionArtifactsHtml } from "../src/scripts/session-artifacts.js";

const entries = [
  { type: "session", id: "s1" },
  {
    type: "custom",
    id: "a1",
    customType: "session_artifacts",
    data: { prs: ["https://github.com/chealt/pi/pull/7"], issues: ["#3"] },
  },
];
const metadata = {
  origin: { repo: "chealt/pi" },
  artifacts: {
    commits: ["0123456789abcdef0123456789abcdef01234567"],
    issues: ["#3"],
  },
};

describe("session-artifacts", () => {
  test("merges the decrypted metadata's artifacts with the entries'", () => {
    expect(sessionArtifacts({ entries, metadata })).toEqual({
      commits: ["0123456789abcdef0123456789abcdef01234567"],
      issues: ["#3"],
      prs: ["https://github.com/chealt/pi/pull/7"],
    });
  });

  test("renders them like SessionArtifacts.astro, linking to origin.repo", () => {
    const html = sessionArtifactsHtml({ entries, metadata });
    expect(html).toStartWith(
      '<section class="session-artifacts card stack tight" aria-label="Artifacts">'
    );
    expect(html).toContain('<div class="group row wrap" data-kind="commits">');
    expect(html).toContain(
      '<a href="https://github.com/chealt/pi/commit/0123456789abcdef0123456789abcdef01234567" rel="noreferrer">0123456</a>'
    );
    expect(html).toContain(
      '<a href="https://github.com/chealt/pi/issues/3" rel="noreferrer">#3</a>'
    );
    expect(html).toContain('data-kind="prs"');
  });

  test("escapes labels and renders nothing without artifacts", () => {
    const html = sessionArtifactsHtml({
      entries: [],
      metadata: { artifacts: { issues: ["<b>x</b>"] } },
    });
    expect(html).toContain('<li class="mono">&lt;b&gt;x&lt;/b&gt;</li>');
    expect(sessionArtifactsHtml({ entries: [] })).toBe("");
    expect(sessionArtifactsHtml()).toBe("");
  });
});
