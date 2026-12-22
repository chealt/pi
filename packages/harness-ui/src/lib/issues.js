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

export { loadIssueSources, sortIssues };
