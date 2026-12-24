import { execFile } from "node:child_process";
import { HARNESS_GIT_STATE_ENTRY } from "@chealt/harness-sync/protocol";

const GIT_TIMEOUT_MS = 5000;

const git = (cwd, args) =>
  new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: GIT_TIMEOUT_MS }, (error, stdout) =>
      resolve(error ? undefined : stdout.trim())
    );
  });

/**
 * The git state of the working tree at `cwd`: `{ remote, branch, head,
 * uncommitted }`, with `uncommitted` the number of changed or untracked
 * files, or `undefined` outside a repository. `remote` and `branch` are
 * null when there is none (detached HEAD).
 */
const readGitState = async (cwd) => {
  const head = await git(cwd, ["rev-parse", "HEAD"]);
  if (head === undefined) {
    return undefined;
  }
  const [branch, remote, status] = await Promise.all([
    git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
    git(cwd, ["remote", "get-url", "origin"]),
    git(cwd, ["status", "--porcelain", "--untracked-files=all"]),
  ]);
  return {
    remote: remote || null,
    branch: branch || null,
    head,
    uncommitted: status ? status.split("\n").filter(Boolean).length : 0,
  };
};

/** The `origin` remote of the repository at `cwd`, or undefined. */
const readRemote = async (cwd) => (await git(cwd, ["remote", "get-url", "origin"])) || undefined;

const sameState = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A pi extension that records the git state at the end of every turn as a
 * `HARNESS_GIT_STATE_ENTRY` custom entry, when it changed, so the session's
 * synced metadata says which commit it is on and how many files are
 * uncommitted: code isn't carried to another runner. `read` replaces
 * `readGitState` in tests.
 */
const createGitStateExtension =
  ({ read = readGitState } = {}) =>
  (pi) => {
    pi.on("turn_end", async (_event, ctx) => {
      try {
        const state = await read(ctx.cwd);
        if (state === undefined) {
          return;
        }
        const last = ctx.sessionManager
          .getEntries()
          .findLast(
            (entry) => entry.type === "custom" && entry.customType === HARNESS_GIT_STATE_ENTRY
          );
        if (!sameState(last?.data, state)) {
          pi.appendEntry(HARNESS_GIT_STATE_ENTRY, state);
        }
      } catch {
        // The git state is a hint for the UI; never fail a turn over it.
      }
    });
  };

export { createGitStateExtension, readGitState, readRemote };
