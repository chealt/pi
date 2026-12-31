import { describe, expect, test } from "bun:test";
import { DEFAULT_WORKFLOW, runnerTemplate } from "../src/runner-templates.js";

describe("runner templates", () => {
  test("places a GitHub workflow under .github/workflows", () => {
    expect(runnerTemplate("github")).toMatchObject({
      path: `.github/workflows/${DEFAULT_WORKFLOW}`,
    });
    expect(runnerTemplate("github", { workflow: "ci.yaml" }).path).toBe(
      ".github/workflows/ci.yaml"
    );
  });

  test("refuses GitHub workflow names that are not local YAML filenames", () => {
    for (const workflow of ["../evil.yml", "dir/run.yml", "run", ".hidden", ".."]) {
      expect(() => runnerTemplate("github", { workflow })).toThrow("is not a workflow filename");
    }
  });
});
