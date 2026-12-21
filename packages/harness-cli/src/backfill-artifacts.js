import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { detectArtifactEvents, detectArtifacts } from "@chealt/harness-core";
import { appendArtifactEvents, appendArtifacts, artifactsFromEntries } from "@chealt/harness-store";

/**
 * Bump to run the backfill again on every machine, e.g. once detection
 * finds more. 2: artifact events (#350).
 */
const BACKFILL_VERSION = 2;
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
 * new entry. Returns the ids of the sessions that got new artifacts or
 * events; a session that fails to read or write is skipped and reported to
 * `logger`.
 * A failure to list the sessions or write the marker is reported too, never
 * thrown: the harness still starts.
 */
const backfillArtifacts = ({ store, agentDir, logger }) => {
  const marker = join(agentDir, MARKER_PATH);
  try {
    if (doneVersion(marker) >= BACKFILL_VERSION) {
      return [];
    }
    const changed = [];
    for (const id of store.list()) {
      try {
        const entries = store.read(id);
        if (entries === undefined || entries.length === 0) {
          continue;
        }
        const before = countOf(artifactsFromEntries(entries));
        const after = countOf(appendArtifacts(store, id, grouped(detectArtifacts(entries))));
        const events = appendArtifactEvents(store, id, detectArtifactEvents(entries));
        if (after > before || events.length > 0) {
          changed.push(id);
        }
      } catch (error) {
        logger?.log?.(`artifacts backfill: session ${id}: ${error?.message ?? error}`);
      }
    }
    try {
      mkdirSync(dirname(marker), { recursive: true });
      writeFileSync(
        marker,
        `${JSON.stringify({ version: BACKFILL_VERSION, sessions: changed.length })}\n`
      );
    } catch (error) {
      logger?.log?.(`artifacts backfill: marker ${marker}: ${error?.message ?? error}`);
    }
    return changed;
  } catch (error) {
    logger?.log?.(`artifacts backfill: ${error?.message ?? error}`);
    return [];
  }
};

export { BACKFILL_VERSION, MARKER_PATH, backfillArtifacts };
