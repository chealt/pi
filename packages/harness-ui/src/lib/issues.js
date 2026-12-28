/** The shared issue view model helpers used by every issue source. */
const sortIssues = (issues) =>
  [...issues].sort(
    (a, b) =>
      String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")) ||
      String(a.identifier ?? "").localeCompare(String(b.identifier ?? ""))
  );

/**
 * Load every source with issues (a `load` function) independently, keeping
 * one failure from hiding the rest. `work` is passed to `load`
 * (harness-work.js's result, or a promise of it).
 * With `dashboard` (`{ user, work }`: who the user is per source and
 * harness-work.js's result), a source with a `dashboard` function loads the
 * home page's candidates instead.
 */
const loadIssueSources = async (sources, { dashboard, work } = {}) =>
  Promise.all(
    sources
      .filter((source) => typeof source.load === "function")
      .map(async (source) => {
        try {
          const issues =
            dashboard && typeof source.dashboard === "function"
              ? await source.dashboard({ user: dashboard.user?.[source.id], work: dashboard.work })
              : await source.load({ work });
          return { source, issues, error: undefined };
        } catch (error) {
          return {
            source,
            issues: [],
            error: error instanceof Error ? error.message : "Unknown error",
          };
        }
      })
  );

/**
 * Each source's pull requests (`source.pullRequests({ user, work })`) as
 * `{ source, prs, error }`, one failure not hiding the rest.
 */
const loadPullRequests = async (sources, { user, work } = {}) =>
  Promise.all(
    sources
      .filter((source) => typeof source.pullRequests === "function")
      .map(async (source) => {
        try {
          return {
            source,
            prs: await source.pullRequests({ user: user?.[source.id], work }),
            error: undefined,
          };
        } catch (error) {
          return {
            source,
            prs: [],
            error: error instanceof Error ? error.message : "Unknown error",
          };
        }
      })
  );

/**
 * Each CI source's failing default branches, `{ source, ci, error }`; a
 * source that fails reports its error and none.
 */
const loadCi = async (sources, { work } = {}) =>
  Promise.all(
    sources
      .filter((source) => typeof source.ci === "function")
      .map(async (source) => {
        try {
          return { source, ci: await source.ci({ work }), error: undefined };
        } catch (error) {
          return {
            source,
            ci: [],
            error: error instanceof Error ? error.message : "Unknown error",
          };
        }
      })
  );

/**
 * Normalized issues as dashboard work items (`dashboard()` in
 * harness-ui-components): `kind: "issue"`, with the source's `assignees`
 * (user ids) or, for an issue without them, none.
 */
const dashboardIssues = (issues) =>
  issues.map((issue) => ({
    ...issue,
    kind: "issue",
    assignees: Array.isArray(issue.assignees) ? issue.assignees : [],
  }));

/**
 * Who the user is in each source, for `dashboard()`'s `user`: `{ user,
 * errors }`, with `user` mapping a source's id to the user's id in it
 * (`{ github: "octocat", linear: "…" }`) and `errors` the sources that
 * couldn't tell, `{ source, error }`. Each source is asked once.
 */
const loadUser = async (sources) => {
  const results = await Promise.all(
    sources
      .filter((source) => typeof source.user === "function")
      .map(async (source) => {
        try {
          return { source, id: await source.user() };
        } catch (error) {
          return { source, error: error instanceof Error ? error.message : "Unknown error" };
        }
      })
  );
  return {
    user: Object.fromEntries(
      results
        .filter((result) => result.id !== undefined)
        .map((result) => [result.source.id, result.id])
    ),
    errors: results
      .filter((result) => result.error !== undefined)
      .map(({ source, error }) => ({ source, error })),
  };
};

export { dashboardIssues, loadCi, loadIssueSources, loadPullRequests, loadUser, sortIssues };
