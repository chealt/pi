/**
 * The home page dashboard's model, shared by `/` and `/issues?bucket=…`: who
 * the user is in each configured issue source, what the harness worked on
 * (the synced sessions, harness-work.js), the candidate issues and pull
 * requests each source loads for them, and `dashboard()`'s ranking of it all.
 */
import { dashboard } from "@chealt/harness-ui-components";
import { harnessClient } from "./harness.js";
import {
  harnessWork,
  sessionItems,
  uniqueWorkItems,
  unlistedPullRequests,
  withSessions,
} from "./harness-work.js";
import { issueSources, savedIssueSources } from "./issue-config.js";
import { dashboardIssues, loadCi, loadIssueSources, loadPullRequests, loadUser } from "./issues.js";
import { waitingSessions } from "./sessions.js";

/** harness-cloud's most per request. */
const LIMIT = 500;

/** What the most recent synced sessions worked on (`harnessWork`), or empty. */
const loadHarnessWork = async (request) =>
  harnessWork(
    await harnessClient(request)
      .listSessions({ limit: LIMIT })
      .catch(() => []),
    { limit: LIMIT }
  );

/**
 * `{ sources, results, prResults, ciResults, identity, model, work, sessions }`:
 * the configured sources, each one's `{ source, issues, error }`, each PR
 * source's `{ source, prs, error }`, each CI source's `{ source, ci, error }`,
 * `loadUser`'s `{ user, errors }`, `dashboard()`'s result, the harness work
 * (`harnessWork`) and the listed sessions. Issues and pull requests recorded
 * by sessions are included even without a configured source, and don't
 * duplicate a source's own item. A pull request that its source was asked
 * about and did not find is left out.
 *
 * `parts` names what the page shows, of `issues`, `prs` and `ci`: the others
 * are not asked for, and are empty.
 *
 * @param {Request} request
 * @param {{ parts?: ("issues" | "prs" | "ci")[] }} [options]
 */
const loadDashboard = async (request, { parts = ["issues", "prs", "ci"] } = {}) => {
  const shows = (part) => parts.includes(part);
  const sources = issueSources(await savedIssueSources(request)).filter(
    (source) => source.configured
  );
  const [identity, sessions] = await Promise.all([
    loadUser(sources),
    // Without its sessions the dashboard still shows the sources' issues.
    harnessClient(request)
      .listSessions({ limit: LIMIT })
      .catch(() => []),
  ]);
  const work = harnessWork(sessions, { limit: LIMIT });
  const [results, prResults, ciResults] = await Promise.all([
    shows("issues") ? loadIssueSources(sources, { user: identity.user, work }) : [],
    shows("prs") ? loadPullRequests(sources, { user: identity.user, work }) : [],
    shows("ci") ? loadCi(sources, { work }) : [],
  ]);
  const sourceIssues = dashboardIssues(results.flatMap((result) => result.issues));
  const issues = withSessions(
    [...sourceIssues, ...uniqueWorkItems(sessionItems(work, "issue"), sourceIssues)],
    work
  );
  const sourcePrs = prResults.flatMap((result) => result.prs);
  const prs = withSessions([...sourcePrs, ...unlistedPullRequests(work, prResults)], work);
  const model = dashboard({
    issues,
    prs,
    user: identity.user,
    sessions: waitingSessions(sessions),
    ci: ciResults.flatMap((result) => result.ci),
  });
  return { sources, results, prResults, ciResults, identity, model, work, sessions };
};

export { loadDashboard, loadHarnessWork };
