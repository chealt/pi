import { describe, expect, test } from "vitest";
import { dashboard, durationSince, shortAge, ISSUE_BUCKETS, PR_BUCKETS } from "../index.js";

const user = { github: "me", linear: "u-me" };

const issue = (id, fields = {}) => ({
  id,
  kind: "issue",
  source: "github",
  identifier: id,
  title: id,
  stateType: "open",
  updatedAt: "2026-01-01T00:00:00Z",
  ...fields,
});
const pr = (id, fields = {}) => issue(id, { kind: "pr", ...fields });

const ids = (sections) =>
  Object.fromEntries(sections.map((section) => [section.id, section.items.map((item) => item.id)]));

describe("dashboard issues", () => {
  test("ranks issues into in progress, review, assigned and unassigned", () => {
    const { issues } = dashboard({
      user,
      issues: [
        issue("unassigned"),
        issue("someone-elses", { assignees: ["other"] }),
        issue("assigned", { assignees: ["me"] }),
        issue("review-requested", { reviewRequestedFrom: ["me"] }),
        issue("in-review", { assignees: ["me"], inReview: true }),
        issue("others-in-review", { assignees: ["other"], inReview: true }),
        issue("working", {
          assignees: ["other"],
          sessions: [{ id: "s1", status: "active", finished: false }],
        }),
        issue("worked-and-done", {
          assignees: ["me"],
          sessions: [{ id: "s2", status: "idle", finished: true }],
        }),
        issue("closed", { assignees: ["me"], stateType: "closed" }),
        issue("linear-done", { source: "linear", assignees: ["u-me"], stateType: "completed" }),
        issue("linear-mine", { source: "linear", assignees: ["u-me"] }),
      ],
    });
    expect(issues.map((section) => section.id)).toEqual(ISSUE_BUCKETS.map((bucket) => bucket.id));
    expect(ids(issues)).toEqual({
      "in-progress": ["working"],
      review: ["in-review", "review-requested"],
      assigned: ["assigned", "linear-mine", "worked-and-done"],
      unassigned: ["unassigned"],
    });
  });

  test("matches the user per source", () => {
    const { issues } = dashboard({
      user,
      // "me" is the user on GitHub, not on Linear.
      issues: [issue("linear", { source: "linear", assignees: ["me"] })],
    });
    expect(ids(issues).assigned).toEqual([]);
  });

  test("puts an item found by several queries in its highest bucket once", () => {
    const { issues } = dashboard({
      user,
      issues: [
        issue("x", {
          assignees: ["me"],
          labels: ["new"],
          updatedAt: "2026-01-02T00:00:00Z",
          title: "New",
        }),
        issue("x", {
          labels: ["old"],
          title: "Old",
          sessions: [{ id: "s1", status: "idle" }],
        }),
        issue("x", { sessions: [{ id: "s1", status: "waiting", finished: false }] }),
      ],
    });
    expect(ids(issues)["in-progress"]).toEqual(["x"]);
    expect(issues[0].items[0]).toMatchObject({
      title: "New",
      assignees: ["me"],
      labels: ["old", "new"],
      sessions: [{ id: "s1", finished: false }],
    });
    expect(issues.flatMap((section) => section.items)).toHaveLength(1);
  });

  test("orders a bucket by most recent activity, then identifier", () => {
    const { issues } = dashboard({
      user,
      issues: [
        issue("b", { updatedAt: "2026-01-01T00:00:00Z" }),
        issue("a", { updatedAt: "2026-01-01T00:00:00Z" }),
        issue("c", { updatedAt: "2026-02-01T00:00:00Z" }),
      ],
    });
    expect(ids(issues).unassigned).toEqual(["c", "a", "b"]);
  });

  test("returns every bucket empty without input", () => {
    expect(dashboard()).toEqual({
      attention: [],
      issues: ISSUE_BUCKETS.map((bucket) => ({ ...bucket, items: [] })),
      prs: PR_BUCKETS.map((bucket) => ({ ...bucket, items: [] })),
    });
  });
});

describe("dashboard pull requests", () => {
  test("puts pull requests found only in session data under the user's open PRs", () => {
    const { prs } = dashboard({
      user,
      prs: [
        pr("session-pr", {
          fromSessions: true,
          checks: "none",
          sessions: [{ id: "s1", status: "idle", finished: true }],
        }),
      ],
    });
    expect(ids(prs).open).toEqual(["session-pr"]);
  });

  test("ranks the user's failing, then open PRs, then reviews, then manual steps", () => {
    const { prs } = dashboard({
      user,
      prs: [
        pr("mine-failing", { author: "me", checks: "failing" }),
        pr("mine-pending", { author: "me", checks: "pending" }),
        pr("mine-passing", { author: "me", checks: "passing", waitingOnManualStep: true }),
        pr("review", { author: "other", reviewRequestedFrom: ["me"], checks: "failing" }),
        pr("manual", { author: "other", waitingOnManualStep: true }),
        pr("unrelated", { author: "other" }),
        pr("merged", { author: "me", stateType: "merged" }),
      ],
    });
    expect(ids(prs)).toEqual({
      failing: ["mine-failing"],
      open: ["mine-passing", "mine-pending"],
      review: ["review"],
      manual: ["manual"],
    });
  });
});

describe("dashboard attention", () => {
  test("lists failing default branches, failing PRs, then sessions waiting for the user", () => {
    const { attention } = dashboard({
      user,
      ci: [
        { id: "ci-old", repo: "o/a", branch: "main", updatedAt: "2026-01-01T00:00:00Z" },
        { id: "ci-new", repo: "o/b", branch: "main", updatedAt: "2026-01-03T00:00:00Z" },
      ],
      prs: [pr("mine-failing", { author: "me", checks: "failing" })],
      sessions: [
        { id: "s-running", status: "active" },
        { id: "s-waiting", status: "waiting", updatedAt: "2026-01-02T00:00:00Z" },
      ],
    });
    expect(attention.map(({ kind, label, item }) => [kind, label, item.id])).toEqual([
      ["ci", "Failing default branch", "ci-new"],
      ["ci", "Failing default branch", "ci-old"],
      ["pr", "Failing pull request", "mine-failing"],
      ["session", "Waiting for your answer", "s-waiting"],
    ]);
  });
});

describe("attention since", () => {
  test("takes a branch's since, a PR's checksSince, else updatedAt", () => {
    const { attention } = dashboard({
      user,
      ci: [
        {
          id: "ci",
          repo: "o/a",
          branch: "main",
          updatedAt: "2026-01-03T00:00:00Z",
          since: "2026-01-01T00:00:00Z",
        },
      ],
      prs: [pr("mine", { author: "me", checks: "failing", checksSince: "2026-01-02T00:00:00Z" })],
      sessions: [{ id: "s", status: "waiting", updatedAt: "2026-01-04T00:00:00Z" }],
    });
    expect(attention.map((entry) => entry.since)).toEqual([
      "2026-01-01T00:00:00Z",
      "2026-01-02T00:00:00Z",
      "2026-01-04T00:00:00Z",
    ]);
  });

  test("durationSince says the largest whole unit", () => {
    const now = Date.parse("2026-01-10T00:00:00Z");
    expect(durationSince("2026-01-07T00:00:00Z", now)).toBe("3 days");
    expect(durationSince("2026-01-09T23:00:00Z", now)).toBe("1 hour");
    expect(durationSince("2026-01-09T23:58:00Z", now)).toBe("2 minutes");
    expect(durationSince("2026-01-09T23:59:59Z", now)).toBe("less than a minute");
    expect(durationSince(undefined, now)).toBeUndefined();
  });
});

describe("shortAge", () => {
  test("is the largest whole unit since a date", () => {
    const now = Date.parse("2026-06-15T12:00:00Z");
    const age = (date) => shortAge(date, now);
    expect(age("2026-06-15T11:59:30Z")).toBe("now");
    expect(age("2026-06-15T11:55:00Z")).toBe("5m");
    expect(age("2026-06-15T09:00:00Z")).toBe("3h");
    expect(age("2026-06-13T11:00:00Z")).toBe("2d");
    expect(age("2026-02-10T12:00:00Z")).toBe("4mo");
    expect(age("2025-01-01T12:00:00Z")).toBe("1y");
    expect(age("2026-06-16T12:00:00Z")).toBe("now");
    expect(age(undefined)).toBeUndefined();
    expect(age("soon")).toBeUndefined();
  });
});
