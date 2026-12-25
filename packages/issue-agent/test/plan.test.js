import { describe, expect, test } from "bun:test";
import {
  buildContinuationPrompt,
  buildPrompt,
  issueDepth,
  issueParent,
  markerFor,
  modelFromLabels,
  parseMarker,
  parsePlan,
  parseResult,
  sessionIdFor,
  subIssueBody,
} from "../src/plan.js";

describe("issue markers", () => {
  test("a root issue has depth 0 and no parent", () => {
    expect(issueDepth("no marker")).toBe(0);
    expect(issueParent("no marker")).toBeUndefined();
  });

  test("reads the parent and depth back from a sub-issue body", () => {
    const body = subIssueBody({ body: "do it", parent: 12, depth: 2 });
    expect(parseMarker(body)).toEqual({ parent: 12, depth: 2 });
    expect(issueDepth(body)).toBe(2);
    expect(issueParent(body)).toBe(12);
  });

  test("ignores a malformed marker", () => {
    expect(parseMarker("<!-- pi-issue-agent {not json} -->")).toBeUndefined();
  });

  test("markerFor writes the same shape the parser reads", () => {
    expect(parseMarker(markerFor({ parent: 3, depth: 1 }))).toEqual({ parent: 3, depth: 1 });
  });
});

describe("model labels", () => {
  test("uses the model in a model: label", () => {
    expect(modelFromLabels(["bug", "model:radius/claude-opus-5-5"])).toBe("radius/claude-opus-5-5");
    expect(modelFromLabels([{ name: "model:radius/deepseek-v4.1-flash" }])).toBe(
      "radius/deepseek-v4.1-flash"
    );
  });

  test("has no model without the label", () => {
    expect(modelFromLabels(["bug", "artisan"])).toBeUndefined();
    expect(modelFromLabels(["model:"])).toBeUndefined();
  });
});

describe("plans and results", () => {
  test("accepts a split plan with sub-issues", () => {
    const plan = parsePlan({
      decision: "split",
      reason: "too big",
      subtasks: [{ title: "one", body: "first" }, { title: "  " }],
    });
    expect(plan).toEqual({
      decision: "split",
      reason: "too big",
      subtasks: [{ title: "one", body: "first" }],
    });
  });

  test("rejects a split plan without sub-issues", () => {
    expect(parsePlan({ decision: "split", subtasks: [] })).toBeUndefined();
  });

  test("accepts a deliver plan without sub-issues", () => {
    expect(parsePlan({ decision: "deliver" })).toEqual({
      decision: "deliver",
      reason: "",
      subtasks: [],
    });
  });

  test("parses results", () => {
    expect(parseResult({ status: "delivered", pr: "https://example.test/1" })).toEqual({
      status: "delivered",
      pr: "https://example.test/1",
      reason: "",
    });
    expect(parseResult({ status: "blocked", reason: "unclear" })).toEqual({
      status: "blocked",
      pr: "",
      reason: "unclear",
    });
    expect(parseResult({ status: "done", reason: "already on main" })).toEqual({
      status: "done",
      pr: "",
      reason: "already on main",
    });
    expect(parseResult({ status: "nope" })).toBeUndefined();
  });
});

describe("session ids", () => {
  test("are stable and valid for a repository and issue", () => {
    expect(sessionIdFor("chealt/pi", 42)).toBe("issue-chealt-pi-42");
    expect(sessionIdFor("chealt/pi", 42)).toBe(sessionIdFor("chealt/pi", 42));
  });
});

describe("prompts", () => {
  test("include the issue, paths and deadline", () => {
    const prompt = buildPrompt({
      issue: { number: 7, title: "Fix it", body: "It is broken", labels: ["bug"] },
      repo: "chealt/pi",
      planPath: "/tmp/7.plan.json",
      resultPath: "/tmp/7.result.json",
      deadline: new Date("2030-01-01T00:00:00.000Z"),
      budgetSeconds: 300,
      depth: 0,
    });
    expect(prompt).toContain("#7: Fix it");
    expect(prompt).toContain("It is broken");
    expect(prompt).toContain("/tmp/7.plan.json");
    expect(prompt).toContain("/tmp/7.result.json");
    expect(prompt).toContain("2030-01-01T00:00:00.000Z");
    expect(prompt).toContain("Do not add `Co-authored-by` trailers to commits or pull requests.");
    expect(prompt).toContain("the CSS check when CSS changed");
    expect(prompt).toContain("code comments and help text");
  });

  test("tell a continuation not to add attribution", () => {
    const prompt = buildContinuationPrompt({
      issue: { number: 7, title: "Fix it", body: "It is broken", labels: [] },
      repo: "chealt/pi",
      planPath: "/tmp/7.plan.json",
      resultPath: "/tmp/7.result.json",
      deadline: new Date("2030-01-01T00:00:00.000Z"),
      budgetSeconds: 300,
    });
    expect(prompt).toContain("Do not add `Co-authored-by` trailers to commits or pull requests.");
    expect(prompt).toContain("the CSS check when CSS changed");
    expect(prompt).toContain("code comments and help text");
  });
});
