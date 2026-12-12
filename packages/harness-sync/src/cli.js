#!/usr/bin/env bun
import { hostname } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { JsonlSessionStore, SqliteSessionStore } from "@chealt/harness-store";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { createSyncClient } from "./client.js";
import { detectOrigin, githubActionsToken } from "./origin.js";

const USAGE = `Usage: chealt-harness-sync <push [id...] | pull <id>> [options]

  push [id...]         Push sessions (default: all) the server has not acknowledged
  pull <id>            Download a session into the local store
  --url <url>          Sync server (default: $CHEALT_SYNC_URL)
  --database <path>    SQLite store (default: <agentDir>/harness/harness.sqlite)
  --sessions <dir>     JSONL store directory instead of SQLite
  -h, --help           Show this help

The token comes from $CHEALT_SYNC_TOKEN, or on GitHub Actions from the
workflow's OIDC token (the job needs "permissions: id-token: write").`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: "string" },
    database: { type: "string" },
    sessions: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

const [command, ...ids] = positionals;
if (
  values.help ||
  !["push", "pull"].includes(command) ||
  (command === "pull" && ids.length !== 1)
) {
  console.warn(USAGE);
  process.exit(values.help ? 0 : 2);
}

const url = values.url ?? process.env.CHEALT_SYNC_URL;
if (!url) {
  console.error("No sync server: pass --url or set CHEALT_SYNC_URL");
  process.exit(2);
}

const token =
  process.env.CHEALT_SYNC_TOKEN ||
  (process.env.GITHUB_ACTIONS === "true"
    ? githubActionsToken({ url, env: process.env })
    : undefined);

const store =
  values.sessions === undefined
    ? new SqliteSessionStore(values.database ?? join(getAgentDir(), "harness/harness.sqlite"))
    : new JsonlSessionStore(values.sessions);

const client = createSyncClient({
  url,
  token,
  origin: detectOrigin(process.env, { host: hostname() }),
});

let failed = false;
try {
  if (command === "pull") {
    const { pulled, sequence } = await client.pull(ids[0], store);
    console.warn(`${ids[0]}: pulled ${pulled} entries (${sequence} in total)`);
  } else {
    const results = await client.pushStore(store, ids.length > 0 ? ids : undefined);
    for (const result of results) {
      if (result.error === undefined) {
        console.warn(`${result.id}: pushed ${result.pushed} entries (${result.sequence} in total)`);
      } else {
        failed = true;
        console.error(`${result.id}: ${result.error.message}`);
      }
    }
  }
} catch (error) {
  failed = true;
  console.error(error.message);
} finally {
  store.close?.();
}
process.exit(failed ? 1 : 0);
