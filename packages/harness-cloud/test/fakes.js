import { Database } from "bun:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { AccountObject } from "../src/account-object.js";
import { createCloudHandler } from "../src/handler.js";
import { SessionObject } from "../src/session-object.js";

/** `ctx.storage.sql` of a Durable Object, on an in-memory SQLite database. */
const sqlStorage = () => {
  const db = new Database(":memory:");
  return {
    exec: (query, ...params) => {
      const rows = db.query(query).all(...params);
      return {
        toArray: () => rows,
        one: () => {
          if (rows.length !== 1) {
            throw new Error(`expected one row, got ${rows.length}`);
          }
          return rows[0];
        },
      };
    },
  };
};

/** A D1 binding on an in-memory SQLite database with the migrations applied. */
const d1 = () => {
  const db = new Database(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(new URL(file, dir), "utf8"));
  }
  const statement = (query, params = []) => ({
    query,
    params,
    bind: (...values) => statement(query, values),
    first: async () => db.query(query).get(...params) ?? null,
    all: async () => ({ results: db.query(query).all(...params) }),
    run: async () => ({ meta: { changes: db.query(query).run(...params).changes } }),
  });
  // Like D1, a batch runs in one transaction.
  const batch = async (statements) =>
    db.transaction(() => statements.map(({ query, params }) => db.query(query).all(...params)))();
  return { prepare: (query) => statement(query), batch, raw: db };
};

/** A Durable Object namespace that keeps one `SessionObject` per name. */
const namespace = ({ pageSize } = {}) => {
  const objects = new Map();
  return {
    objects,
    idFromName: (name) => name,
    get: (name) => {
      let object = objects.get(name);
      if (object === undefined) {
        object = new SessionObject({ storage: { sql: sqlStorage() } }, {}, { pageSize });
        objects.set(name, object);
      }
      return { fetch: (request) => object.fetch(request) };
    },
  };
};

/** A Durable Object namespace that keeps one `AccountObject` per name. */
const accountNamespace = () => {
  const objects = new Map();
  return {
    objects,
    idFromName: (name) => name,
    get: (name) => {
      let object = objects.get(name);
      if (object === undefined) {
        object = new AccountObject();
        objects.set(name, object);
      }
      return { fetch: (request) => object.fetch(request) };
    },
  };
};

const createTestCloud = ({ env = {}, pageSize = 3, ...options } = {}) => {
  const bindings = {
    SESSIONS: namespace({ pageSize }),
    ACCOUNTS: accountNamespace(),
    DB: d1(),
    SESSION_SECRET: "test-secret",
    ALLOWED_REPOSITORIES: "chealt/pi",
    ...env,
  };
  const fetch = createCloudHandler(bindings, options);
  return { env: bindings, fetch };
};

export { accountNamespace, createTestCloud, d1, namespace, sqlStorage };
