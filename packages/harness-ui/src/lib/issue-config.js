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
  JIRA_API_TOKEN,
  JIRA_BASE_URL,
  JIRA_EMAIL,
  JIRA_JQL,
  JIRA_PROJECT,
} from "astro:env/server";
import { fetchGithubDashboardIssues, fetchGithubIssues, fetchGithubUser } from "./github.js";
import { fetchGithubDefaultBranchCi } from "./github-ci.js";
import { fetchGithubPullRequests } from "./github-prs.js";
import { fetchJiraDashboardIssues, fetchJiraIssues, fetchJiraUser } from "./jira.js";
import { fetchLinearDashboardIssues, fetchLinearIssues, fetchLinearViewer } from "./linear.js";

const list = (value) =>
  String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * The configured issue sources, each with its own `load` function (for
 * `/issues`), a `dashboard({ user, work })` function (the home page's
 * candidates: also the issues assigned to `user`, the source's user id, and
 * the ones in `work`, harness-work.js's) and a `user` function that
 * resolves the token's user id in that source. A source with pull requests
 * also has `pullRequests({ user, work })`, the dashboard's PR work items,
 * and one with CI `ci({ work })`, its failing default branches.
 */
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
      dashboard: ({ user, work }) =>
        fetchGithubDashboardIssues({
          token: GITHUB_TOKEN,
          repositories,
          work,
          user,
          apiUrl: GITHUB_API_URL,
        }),
      pullRequests: ({ user, work }) =>
        fetchGithubPullRequests({
          token: GITHUB_TOKEN,
          repositories,
          work,
          user,
          apiUrl: GITHUB_API_URL,
        }),
      ci: ({ work }) =>
        fetchGithubDefaultBranchCi({
          token: GITHUB_TOKEN,
          repositories,
          work,
          apiUrl: GITHUB_API_URL,
        }),
      user: () => fetchGithubUser({ token: GITHUB_TOKEN, apiUrl: GITHUB_API_URL }),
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
      dashboard: ({ work }) =>
        fetchLinearDashboardIssues({
          apiKey: LINEAR_API_KEY,
          team: LINEAR_TEAM || undefined,
          project: LINEAR_PROJECT || undefined,
          work,
          apiUrl: LINEAR_API_URL,
        }),
      user: () => fetchLinearViewer({ apiKey: LINEAR_API_KEY, apiUrl: LINEAR_API_URL }),
    },
    {
      id: "jira",
      label: "Jira",
      configured: Boolean(JIRA_BASE_URL && JIRA_EMAIL && JIRA_API_TOKEN),
      load: () =>
        fetchJiraIssues({
          baseUrl: JIRA_BASE_URL,
          email: JIRA_EMAIL,
          apiToken: JIRA_API_TOKEN,
          jql: JIRA_JQL || undefined,
          project: JIRA_PROJECT || undefined,
        }),
      dashboard: ({ work }) =>
        fetchJiraDashboardIssues({
          baseUrl: JIRA_BASE_URL,
          email: JIRA_EMAIL,
          apiToken: JIRA_API_TOKEN,
          jql: JIRA_JQL || undefined,
          project: JIRA_PROJECT || undefined,
          work,
        }),
      user: () =>
        fetchJiraUser({ baseUrl: JIRA_BASE_URL, email: JIRA_EMAIL, apiToken: JIRA_API_TOKEN }),
    },
  ];
};

export { issueSources };
