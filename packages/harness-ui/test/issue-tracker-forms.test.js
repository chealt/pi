import { describe, expect, test } from "bun:test";
import { githubOutcome, trackerFromForm, trackerState } from "../src/lib/issue-tracker-forms.js";

const form = (entries) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(entries)) {
    data.set(name, value);
  }
  return data;
};

describe("trackerFromForm", () => {
  test("takes the tracker's fields and a typed token", () => {
    expect(
      trackerFromForm(
        form({
          source: "jira",
          baseUrl: " https://acme.atlassian.net ",
          email: "ada@acme.dev",
          project: "OPS",
          jql: "",
          repositories: "ignored/repo",
          secret: "jira-token",
        })
      )
    ).toEqual({
      source: "jira",
      body: {
        config: {
          baseUrl: "https://acme.atlassian.net",
          email: "ada@acme.dev",
          project: "OPS",
          jql: "",
        },
        secret: "jira-token",
      },
    });
  });

  test("a blank token keeps the saved one", () => {
    expect(
      trackerFromForm(form({ source: "github", repositories: "chealt/pi", secret: " " }))
    ).toEqual({ source: "github", body: { config: { repositories: "chealt/pi" } } });
  });

  test("an unknown tracker is no tracker", () => {
    expect(trackerFromForm(form({ source: "trello" }))).toBeUndefined();
  });
});

describe("trackerState", () => {
  const environment = [
    { id: "github", configured: true },
    { id: "linear", configured: false },
  ];

  test("the user's saved tracker, else the environment's, else none", () => {
    expect(trackerState([{ source: "github" }], "github", environment)).toBe("saved");
    expect(trackerState([{ source: "github", connection: "app" }], "github", environment)).toBe(
      "app"
    );
    expect(
      trackerState([{ source: "github", connection: "app", lapsed: true }], "github", environment)
    ).toBe("lapsed");
    expect(trackerState([], "github", environment)).toBe("env");
    expect(trackerState(undefined, "linear", environment)).toBe("none");
    expect(trackerState([], "jira", environment)).toBe("none");
  });
});

describe("githubOutcome", () => {
  const outcome = (query) => githubOutcome(new URLSearchParams(query));

  test("says how connecting GitHub went, and nothing otherwise", () => {
    expect(outcome("connected=github").status).toBe("Connected GitHub.");
    expect(outcome("connected=github&setup_action=request").status).toContain("approve");
    expect(outcome("github=cancelled").notice).toContain("cancelled");
    expect(outcome("github=toString")).toEqual({});
    expect(outcome("saved=linear")).toEqual({});
  });
});
