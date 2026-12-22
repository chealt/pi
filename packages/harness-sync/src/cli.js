#!/usr/bin/env bun
import { hostname } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { JsonlSessionStore, SqliteSessionStore } from "@chealt/harness-store";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { createSyncClient } from "./client.js";
import { forgetSyncCredentials, resolveSyncConfig, syncServerUrl } from "./config.js";
import { loginToSync } from "./machine-login.js";
import { publishDevicePrekeys } from "./prekeys.js";
import { detectOrigin } from "./origin.js";
import { SHARE_USAGE, runShareCommand, validShareCommand } from "./share-cli.js";

const USAGE = `Usage: chealt-harness-sync <command> [options]

  push [id...]         Push sessions (default: all) the server has not acknowledged
  pull <id>            Download a session into the local store
  login                Sign in with a device code; stores a token in the agent dir
                       (same as \`chealt-harness login\`)
  logout               Forget the stored token (revoke it on the server's token page)
${SHARE_USAGE}
  --url <url>          Sync server (default: $CHEALT_SYNC_URL, the stored one, or
                       the deployed harness-cloud)
  --database <path>    SQLite store (default: <agentDir>/harness/harness.sqlite)
  --sessions <dir>     JSONL store directory instead of SQLite
  --auth github-oidc   Send the workflow's GitHub OIDC ID token as the Bearer
                       token (same as $CHEALT_SYNC_AUTH=github-oidc)
  -h, --help           Show this help

The token comes from $CHEALT_SYNC_TOKEN, the one \`login\` stored in
<agentDir>/harness/sync.json, or on GitHub Actions from the workflow's OIDC
token (the job needs "permissions: id-token: write"), or on Bitbucket
Pipelines from the step's OIDC token. Sharing needs sessions
pushed with end-to-end encryption (CHEALT_HARNESS_SYNC_E2E=1) and the device
id \`login\` stored.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: "string" },
    database: { type: "string" },
    sessions: { type: "string" },
    auth: { type: "string" },
    group: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

const [command, ...ids] = positionals;
const sharing = ["share", "unshare", "group"].includes(command);
if (
  values.help ||
  !["push", "pull", "login", "logout", "share", "unshare", "group"].includes(command) ||
  (command === "pull" && ids.length !== 1) ||
  (sharing && !validShareCommand(positionals, { group: values.group })) ||
  (!sharing && values.group !== undefined)
) {
  console.warn(USAGE);
  process.exit(values.help ? 0 : 2);
}

const agentDir = getAgentDir();

if (command === "logout") {
  console.warn(`Removed ${forgetSyncCredentials(agentDir)}`);
  process.exit(0);
}

const url = syncServerUrl({ agentDir, url: values.url });

if (command === "login") {
  try {
    const { path, prekeys } = await loginToSync({
      agentDir,
      url,
      label: `chealt-harness-sync on ${hostname()}`,
      onCode: ({ userCode, verificationUriComplete }) =>
        console.warn(
          `Open ${verificationUriComplete} in a browser, sign in with your passkey and approve the code ${userCode}`
        ),
    });
    console.warn(`Signed in; the token is in ${path}`);
    if (prekeys?.error !== undefined) {
      console.warn(`Could not publish this device's prekeys: ${prekeys.error.message}`);
    }
    process.exit(0);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

if (sharing) {
  try {
    const env = {
      ...process.env,
      CHEALT_SYNC: undefined,
      ...(values.auth === undefined ? {} : { CHEALT_SYNC_AUTH: values.auth }),
    };
    for (const line of await runShareCommand(positionals, {
      group: values.group,
      agentDir,
      url,
      env,
    })) {
      console.warn(line);
    }
    process.exit(0);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

const { token, userId, deviceId } = resolveSyncConfig({
  agentDir,
  env: {
    ...process.env,
    CHEALT_SYNC: undefined,
    ...(values.auth === undefined ? {} : { CHEALT_SYNC_AUTH: values.auth }),
  },
  url,
}) ?? { token: undefined };

const store =
  values.sessions === undefined
    ? new SqliteSessionStore(values.database ?? join(getAgentDir(), "harness/harness.sqlite"))
    : new JsonlSessionStore(values.sessions);

const client = createSyncClient({
  url,
  token,
  origin: detectOrigin(process.env, { host: hostname() }),
});

if (userId !== undefined && deviceId !== undefined) {
  try {
    await publishDevicePrekeys({
      agentDir,
      client: createSyncClient({ url, token, userId }),
      userId,
      deviceId,
    });
  } catch (error) {
    console.warn(`Could not publish this device's prekeys: ${error.message}`);
  }
}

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
