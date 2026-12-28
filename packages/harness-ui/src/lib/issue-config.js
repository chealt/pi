/**
 * Server-only issue source configuration from the runtime environment.
 * Tokens stay on the server; the page only renders the normalized issues.
 */
import {
  BITBUCKET_API_TOKEN,
  BITBUCKET_API_URL,
  BITBUCKET_EMAIL,
  BITBUCKET_REPOSITORY,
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
import { cloud } from "./account.js";
import {
  fetchBitbucketDefaultBranchCi,
  fetchBitbucketPullRequests,
  fetchBitbucketUser,
} from "./bitbucket.js";
import {
  fetchGithubAppRepositories,
  fetchGithubDashboardIssues,
  fetchGithubIssues,
  fetchGithubUser,
} from "./github.js";
import { fetchGithubDefaultBranchCi } from "./github-ci.js";
import { fetchGithubPullRequests } from "./github-prs.js";
import { fetchGithubWorkIssues } from "./github-work-issues.js";
import { githubScope } from "./github-scope.js";
import { fetchJiraDashboardIssues, fetchJiraIssues, fetchJiraUser } from "./jira.js";
import { fetchLinearDashboardIssues, fetchLinearIssues, fetchLinearViewer } from "./linear.js";

const list = (value) =>
  String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * Each tracker's settings: the signed-in user's saved ones (harness-cloud's
 * `GET /v1/issue-sources/credentials`, `saved`) where they saved that
 * tracker, else the server's environment. A saved tracker replaces the
 * environment's settings for it entirely; the API URLs stay the
 * environment's.
 *
 * @param {{ source: string, config: Record<string, string>, connection?: "app" | "token", secret: string, error?: string }[]} [saved]
 */
const issueSettings = (saved = []) => {
  const of = (source) => saved.find((entry) => entry.source === source);
  const github = of("github");
  const linear = of("linear");
  const jira = of("jira");
  return {
    github: github
      ? {
          token: github.secret,
          repositories: list(github.config.repositories),
          app: github.connection === "app",
          error: github.error,
          saved: true,
        }
      : { token: GITHUB_TOKEN, repositories: list(GITHUB_REPOSITORY), saved: false },
    linear: linear
      ? {
          apiKey: linear.secret,
          team: linear.config.team,
          project: linear.config.project,
          saved: true,
        }
      : {
          apiKey: LINEAR_API_KEY,
          team: LINEAR_TEAM || undefined,
          project: LINEAR_PROJECT || undefined,
          saved: false,
        },
    jira: jira
      ? {
          baseUrl: jira.config.baseUrl,
          email: jira.config.email,
          apiToken: jira.secret,
          jql: jira.config.jql,
          project: jira.config.project,
          saved: true,
        }
      : {
          baseUrl: JIRA_BASE_URL,
          email: JIRA_EMAIL,
          apiToken: JIRA_API_TOKEN,
          jql: JIRA_JQL || undefined,
          project: JIRA_PROJECT || undefined,
          saved: false,
        },
  };
};

/**
 * `load()`'s answer, or `fallback` when there are no saved trackers to ask
 * for: signed out (`401`), or a harness without harness-cloud (`404`). Any
 * other failure rejects, rather than passing for "nothing saved" and showing
 * the environment's trackers in place of the user's.
 */
const unlessNoAccount = async (load, fallback) => {
  try {
    return await load();
  } catch (error) {
    if (error.status === 401 || error.status === 404) {
      return fallback;
    }
    throw error;
  }
};

/** The signed-in user's saved trackers with their tokens. Server only. */
const savedIssueSources = (request) =>
  unlessNoAccount(() => cloud(request, "/v1/issue-sources/credentials"), []);

/** The same without the tokens, for the settings page; undefined without an account. */
const listIssueSources = (request) =>
  unlessNoAccount(() => cloud(request, "/v1/issue-sources"), undefined);

/**
 * Whether GitHub can be connected with harness-cloud's GitHub App, and where
 * to change its repositories: `{ available, installUrl? }`.
 */
const githubConnection = (request) =>
  unlessNoAccount(() => cloud(request, "/v1/issue-sources/github/connect"), { available: false });

/**
 * The configured issue sources, each with its own `load({ work })` function
 * (for `/issues`; `work` may be a promise, and `loadsWork` tells that the
 * answer includes every open issue in it), a `dashboard({ user, work })` function (the home page's
 * candidates: also the issues assigned to `user`, the source's user id, and
 * the ones in `work`, harness-work.js's) and a `user` function that
 * resolves the token's user id in that source. A source with pull requests
 * also has `pullRequests({ user, work })`, the dashboard's PR work items,
 * and one with CI `ci({ work })`, its failing default branches. Bitbucket has
 * only those, no issues (no `load`), and only the environment configures it.
 * `saved` is `savedIssueSources`'s answer.
 */
const issueSources = (saved = []) => {
  /** `load()`'s issues and the open recorded ones that it doesn't have. */
  const withWorkIssues = async (load, work) => {
    const [issues, recorded] = await Promise.all([
      load(),
      Promise.resolve(work).then((value) =>
        fetchGithubWorkIssues({ token: github.token, work: value, apiUrl: GITHUB_API_URL })
      ),
    ]);
    const ids = new Set(issues.map((issue) => issue.id));
    return [...issues, ...recorded.filter((issue) => !ids.has(issue.id))];
  };
  const { github, linear, jira } = issueSettings(saved);
  const scope = githubScope({
    ...github,
    listRepositories: () =>
      fetchGithubAppRepositories({ token: github.token, apiUrl: GITHUB_API_URL }),
  });
  const bitbucket = {
    email: BITBUCKET_EMAIL,
    apiToken: BITBUCKET_API_TOKEN,
    apiUrl: BITBUCKET_API_URL,
  };
  const bitbucketRepositories = list(BITBUCKET_REPOSITORY);
  return [
    {
      id: "github",
      label: "GitHub",
      configured: github.app || Boolean(github.token && github.repositories.length > 0),
      loadsWork: true,
      load: ({ work } = {}) =>
        withWorkIssues(
          async () =>
            fetchGithubIssues({
              token: github.token,
              repositories: (await scope()).repositories,
              apiUrl: GITHUB_API_URL,
            }),
          work
        ),
      dashboard: ({ user, work }) =>
        withWorkIssues(
          async () =>
            fetchGithubDashboardIssues({
              token: github.token,
              ...(await scope(work)),
              user,
              apiUrl: GITHUB_API_URL,
            }),
          work
        ),
      pullRequests: async ({ user, work }) =>
        fetchGithubPullRequests({
          token: github.token,
          ...(await scope(work)),
          user,
          apiUrl: GITHUB_API_URL,
        }),
      ci: async ({ work }) =>
        fetchGithubDefaultBranchCi({
          token: github.token,
          ...(await scope(work)),
          apiUrl: GITHUB_API_URL,
        }),
      user: async () => {
        if (github.error !== undefined) {
          throw new Error(github.error);
        }
        // Everything after the user needs the repositories: list them
        // meanwhile. What asks for them reports a failure.
        scope().catch(() => {});
        return fetchGithubUser({ token: github.token, apiUrl: GITHUB_API_URL });
      },
    },
    {
      id: "linear",
      label: "Linear",
      configured: Boolean(linear.apiKey),
      load: () =>
        fetchLinearIssues({
          apiKey: linear.apiKey,
          team: linear.team,
          project: linear.project,
          apiUrl: LINEAR_API_URL,
        }),
      dashboard: ({ work }) =>
        fetchLinearDashboardIssues({
          apiKey: linear.apiKey,
          team: linear.team,
          project: linear.project,
          work,
          apiUrl: LINEAR_API_URL,
        }),
      user: () => fetchLinearViewer({ apiKey: linear.apiKey, apiUrl: LINEAR_API_URL }),
    },
    {
      id: "jira",
      label: "Jira",
      configured: Boolean(jira.baseUrl && jira.email && jira.apiToken),
      load: () =>
        fetchJiraIssues({
          baseUrl: jira.baseUrl,
          email: jira.email,
          apiToken: jira.apiToken,
          jql: jira.jql,
          project: jira.project,
        }),
      dashboard: ({ work }) =>
        fetchJiraDashboardIssues({
          baseUrl: jira.baseUrl,
          email: jira.email,
          apiToken: jira.apiToken,
          jql: jira.jql,
          project: jira.project,
          work,
        }),
      user: () =>
        fetchJiraUser({ baseUrl: jira.baseUrl, email: jira.email, apiToken: jira.apiToken }),
    },
    {
      id: "bitbucket",
      label: "Bitbucket",
      configured: Boolean(BITBUCKET_EMAIL && BITBUCKET_API_TOKEN),
      pullRequests: ({ user, work }) =>
        fetchBitbucketPullRequests({
          ...bitbucket,
          repositories: bitbucketRepositories,
          work,
          user,
        }),
      ci: ({ work }) =>
        fetchBitbucketDefaultBranchCi({ ...bitbucket, repositories: bitbucketRepositories, work }),
      user: () => fetchBitbucketUser(bitbucket),
    },
  ];
};

export { githubConnection, issueSources, listIssueSources, savedIssueSources };
