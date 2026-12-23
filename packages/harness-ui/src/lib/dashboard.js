/**
 * The home page dashboard's model, shared by `/` and `/issues?bucket=…`: who
 * the user is in each configured issue source, what the harness worked on
 * (the synced sessions, harness-work.js), the candidate issues and pull
 * requests each source loads for them, and `dashboard()`'s ranking of it all.
 */
import { dashboard } from "@chealt/harness-ui-components";
import { harnessClient } from "./harness.js";
import { harnessWork, withSessions } from "./harness-work.js";
import { issueSources } from "./issue-config.js";
import { dashboardIssues, loadIssueSources, loadPullRequests, loadUser } from "./issues.js";
import { waitingSessions } from "./sessions.js";

/** harness-cloud's most per request. */
const LIMIT = 500;

/**
 * `{ sources, results, prResults, identity, model }`: the configured
 * sources, each one's `{ source, issues, error }`, each PR source's
 * `{ source, prs, error }`, `loadUser`'s `{ user, errors }` and
 * `dashboard()`'s result.
 */
const loadDashboard = async (request) => {
  const sources = issueSources().filter((source) => source.configured);
  const [identity, sessions] = await Promise.all([
    loadUser(sources),
    // Without its sessions the dashboard still shows the sources' issues.
    harnessClient(request)
      .listSessions({ limit: LIMIT })
      .catch(() => []),
  ]);
  const work = harnessWork(sessions, { limit: LIMIT });
  const [results, prResults] = await Promise.all([
    loadIssueSources(sources, { user: identity.user, work }),
    loadPullRequests(sources, { user: identity.user, work }),
  ]);
  const model = dashboard({
    issues: withSessions(dashboardIssues(results.flatMap((result) => result.issues)), work),
    prs: withSessions(
      prResults.flatMap((result) => result.prs),
      work
    ),
    user: identity.user,
    sessions: waitingSessions(sessions),
  });
  return { sources, results, prResults, identity, model };
};

export { loadDashboard };
