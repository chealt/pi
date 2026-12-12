#!/usr/bin/env bun
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_HOSTNAME, DEFAULT_PORT, serveHarness } from "./bun.js";

const USAGE = `Usage: chealt-harness-server [options]

  --host <host>        Address to bind (default ${DEFAULT_HOSTNAME})
  --port <port>        Port (default ${DEFAULT_PORT})
  --cwd <path>         Working directory of new sessions (default: current)
  --database <path>    SQLite store (default: <agentDir>/harness/harness.sqlite)
  --sessions <dir>     JSONL store directory instead of SQLite
  --allow-origin <o>   Allow this origin with CORS
  -h, --help           Show this help

Set CHEALT_HARNESS_TOKEN to require "Authorization: Bearer <token>".`;

const { values } = parseArgs({
  options: {
    host: { type: "string" },
    port: { type: "string" },
    cwd: { type: "string" },
    database: { type: "string" },
    sessions: { type: "string" },
    "allow-origin": { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.warn(USAGE);
  process.exit(0);
}

const { url, stop } = serveHarness({
  hostname: values.host,
  port: values.port === undefined ? undefined : Number(values.port),
  cwd: values.cwd === undefined ? undefined : resolve(values.cwd),
  databasePath: values.database,
  storeDirectory: values.sessions,
  allowOrigin: values["allow-origin"],
  token: process.env.CHEALT_HARNESS_TOKEN || undefined,
  onError: (error) => console.error(error),
});
console.warn(`chealt-harness-server listening on ${url}`);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stop().then(() => process.exit(0));
  });
}
