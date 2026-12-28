import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { detectArtifactEvents, detectArtifacts } from "@chealt/harness-core";
import { commitResolver } from "./resolve-commit.js";
import { appendArtifactEvents, appendArtifacts, artifactsFromEntries } from "@chealt/harness-store";

/**
 * Bump to run the backfill again on every machine, e.g. once detection
 * finds more. 2: artifact events (#350). 3: every session, so the sync
 * server gets their `toolCalls` and `artifactEvents` metadata (#403). 4:
 * every session again, for their tool calls' times (#412). 5: commit links
 * with full SHAs, the only ones GitHub serves (#435). 6: Bitbucket Cloud
 * artifacts, PRs and issues (#447). 7: work items and PRs created with
 * twg/acli (#446). 8: every session's metadata again, so the sessions
 * waiting for their user's answer say so (`waitingForUser`, #469). 9: and
 * again, so the ones another session replaced no longer say so.
 */
const BACKFILL_VERSION = 9;
const MARKER_PATH = "harness/artifacts-backfill.json";

const KIND_OF_TYPE = { commit: "commits", issue: "issues", pr: "prs" };

/** The version of the last backfill on this machine, or 0. */
const doneVersion = (marker) => {
  try {
    return JSON.parse(readFileSync(marker, "utf8")).version ?? 0;
  } catch {
    return 0;
  }
};

const countOf = (artifacts) =>
  Object.values(artifacts).reduce((total, list) => total + list.length, 0);

/** `detectArtifacts`' list as `{ commits, issues, prs }`. */
const grouped = (detected) => {
  const artifacts = { commits: [], issues: [], prs: [] };
  for (const artifact of detected) {
    artifacts[KIND_OF_TYPE[artifact.type]]?.push(artifact);
  }
  return artifacts;
};

/**
 * Record the commits, issues and pull requests of sessions from before
 * harness-core recorded them as a session runs (#334): once per
 * `BACKFILL_VERSION`, detect them in every session in `store` and append
 * the ones it doesn't have yet as a session-artifacts entry, and their
 * events (`detectArtifactEvents`) as an artifact-events entry. Synchronous,
 * so it runs before a session opens and that session's manager loads the
 * new entry. Returns the ids of every session it read, changed or not, so
 * the caller re-pushes their metadata to the sync server (#403), or `[]`
 * when it already ran; a session that fails to read or write is skipped
 * and reported to `logger`. `resolverFor(cwd)` makes the `resolveCommit` for
 * a session's working directory (`commitResolver`, by default).
 * A failure to list the sessions or write the marker is reported too, never
 * thrown: the harness still starts.
 */
const backfillArtifacts = ({ store, agentDir, logger, resolverFor = commitResolver }) => {
  const marker = join(agentDir, MARKER_PATH);
  try {
    if (doneVersion(marker) >= BACKFILL_VERSION) {
      return [];
    }
    const read = [];
    let changed = 0;
    for (const id of store.list()) {
      try {
        const entries = store.read(id);
        if (entries === undefined || entries.length === 0) {
          continue;
        }
        const before = countOf(artifactsFromEntries(entries));
        const after = countOf(
          appendArtifacts(
            store,
            id,
            grouped(
              detectArtifacts(entries, {
                resolveCommit:
                  typeof entries[0]?.cwd === "string" ? resolverFor(entries[0].cwd) : undefined,
              })
            )
          )
        );
        const events = appendArtifactEvents(store, id, detectArtifactEvents(entries));
        read.push(id);
        if (after > before || events.length > 0) {
          changed += 1;
        }
      } catch (error) {
        logger?.log?.(`artifacts backfill: session ${id}: ${error?.message ?? error}`);
      }
    }
    try {
      mkdirSync(dirname(marker), { recursive: true });
      writeFileSync(
        marker,
        `${JSON.stringify({ version: BACKFILL_VERSION, sessions: changed })}\n`
      );
    } catch (error) {
      logger?.log?.(`artifacts backfill: marker ${marker}: ${error?.message ?? error}`);
    }
    return read;
  } catch (error) {
    logger?.log?.(`artifacts backfill: ${error?.message ?? error}`);
    return [];
  }
};

export { BACKFILL_VERSION, MARKER_PATH, backfillArtifacts };
