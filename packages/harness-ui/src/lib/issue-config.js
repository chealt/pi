/**
 * Server-only issue source configuration from the runtime environment.
 * Tokens stay on the server; the page only renders the normalized issues.
 */
import {
  GITHUB_API_URL,
  GITHUB_REPOSITORY,
  GITHUB_TOKEN,
  LINEAR_API_KEY,
  LINEAR_API_URL,
  LINEAR_PROJECT,
  LINEAR_TEAM,
} from "astro:env/server";
import { fetchGithubIssues } from "./github.js";
import { fetchLinearIssues } from "./linear.js";

const list = (value) =>
  String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/** The configured issue sources, each with its own load function. */
const issueSources = () => {
  const repositories = list(GITHUB_REPOSITORY);
  return [
    {
      id: "github",
      label: "GitHub",
      configured: Boolean(GITHUB_TOKEN && repositories.length > 0),
      load: () =>
        fetchGithubIssues({
          token: GITHUB_TOKEN,
          repositories,
          apiUrl: GITHUB_API_URL,
        }),
    },
    {
      id: "linear",
      label: "Linear",
      configured: Boolean(LINEAR_API_KEY),
      load: () =>
        fetchLinearIssues({
          apiKey: LINEAR_API_KEY,
          team: LINEAR_TEAM || undefined,
          project: LINEAR_PROJECT || undefined,
          apiUrl: LINEAR_API_URL,
        }),
    },
  ];
};

export { issueSources };
