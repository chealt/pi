import { describe, expect, test } from "bun:test";
import { listItems, pageTitle } from "../src/lib/sessions.js";

describe("listItems", () => {
  test("titles sessions by date and time with the first prompt as subtitle", () => {
    const items = listItems([
      { id: "a", timestamp: "2026-01-02T03:04:00.000Z", prompt: "Fix the bug" },
      { id: "b", timestamp: "2026-02-02T10:30:00.000Z" },
    ]);
    expect(items).toEqual([
      { id: "b", title: "2 Feb 2026, 10:30", subtitle: undefined, status: "finished" },
      { id: "a", title: "2 Jan 2026, 03:04", subtitle: "Fix the bug", status: "finished" },
    ]);
  });
});

describe("pageTitle", () => {
  test("is the page name and the subtitle separated by a dash", () => {
    expect(pageTitle({ id: "a", subtitle: "Fix the bug" })).toBe("Session - Fix the bug");
  });

  test("is the page name alone without a subtitle", () => {
    expect(pageTitle({ id: "a" })).toBe("Session");
    expect(pageTitle(undefined)).toBe("Session");
  });
});
