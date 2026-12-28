/** The most repositories to ask GitHub about per page load. */
const MAX_REPOS = 10;

/**
 * Which repositories to load, as `scope(work)`: `{ repositories, work }`.
 *
 * A pasted token or the environment lists them, and `work` (harness-work.js)
 * passes through. A GitHub App connection (`app`) has them from GitHub, asked
 * once: those the harness worked in first, then the most recently pushed.
 * `work` then only keeps connected repositories, as one the app can't read
 * would fail the whole source. Rejects with the connection's `error`.
 *
 * @param {{ app?: boolean, error?: string, repositories: string[], listRepositories: () => Promise<string[]> }} options
 */
const githubScope = ({ app = false, error, repositories, listRepositories }) => {
  let listed;
  return async (work) => {
    if (!app) {
      return { repositories, work };
    }
    if (error !== undefined) {
      throw new Error(error);
    }
    listed ??= listRepositories();
    const connected = await listed;
    // GitHub's names are case-insensitive; a git remote may differ in case.
    const names = new Map(connected.map((repo) => [repo.toLowerCase(), repo]));
    const nameOf = (repo) => names.get(String(repo).toLowerCase());
    const repos = (work?.repos ?? [])
      .filter((entry) => entry?.host === "github.com" && nameOf(entry.repo) !== undefined)
      .map((entry) => ({ ...entry, repo: nameOf(entry.repo) }));
    return {
      repositories: [...new Set([...repos.map((entry) => entry.repo), ...connected])].slice(
        0,
        MAX_REPOS
      ),
      work: work === undefined ? undefined : { ...work, repos },
    };
  };
};

export { githubScope };
