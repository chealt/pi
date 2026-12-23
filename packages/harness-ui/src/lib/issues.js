/** The shared issue view model helpers used by every issue source. */
const sortIssues = (issues) =>
  [...issues].sort(
    (a, b) =>
      String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")) ||
      String(a.identifier ?? "").localeCompare(String(b.identifier ?? ""))
  );

/** Load every source independently, keeping one failure from hiding the rest. */
const loadIssueSources = async (sources) =>
  Promise.all(
    sources.map(async (source) => {
      try {
        return { source, issues: await source.load(), error: undefined };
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
 * Normalized issues as dashboard work items (`dashboard()` in
 * harness-ui-components): `kind: "issue"`, and the single `assignee` as
 * `assignees`.
 */
const dashboardIssues = (issues) =>
  issues.map((issue) => ({
    ...issue,
    kind: "issue",
    assignees: issue.assignee ? [issue.assignee] : [],
  }));

export { dashboardIssues, loadIssueSources, sortIssues };
