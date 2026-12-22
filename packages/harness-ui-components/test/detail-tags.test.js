import { describe, expect, test } from "vitest";
import { detailTags } from "../src/detail-tags.js";

const summary = (detail) =>
  detailTags(detail).map(({ kind, text, className }) => ({
    kind,
    text,
    mono: className.split(" ").includes("mono"),
  }));

describe("detail tags", () => {
  test("classifies each part of a detail string", () => {
    expect(summary("local · chealt/pi · /work/pi")).toEqual([
      { kind: "local", text: "local", mono: false },
      { kind: "repo", text: "chealt/pi", mono: false },
      { kind: "path", text: "/work/pi", mono: true },
    ]);
    expect(summary("github-actions · chealt/pi")).toEqual([
      { kind: "runner", text: "github-actions", mono: false },
      { kind: "repo", text: "chealt/pi", mono: false },
    ]);
    expect(summary("~")).toEqual([{ kind: "path", text: "~", mono: true }]);
    expect(summary("C:\\work")).toEqual([{ kind: "path", text: "C:\\work", mono: true }]);
  });

  test("trims parts, drops empty ones and ignores missing detail", () => {
    expect(summary(" local  ·  chealt/pi ")).toEqual([
      { kind: "local", text: "local", mono: false },
      { kind: "repo", text: "chealt/pi", mono: false },
    ]);
    expect(summary(" · ")).toEqual([]);
    expect(summary(undefined)).toEqual([]);
    expect(summary(null)).toEqual([]);
  });
});
