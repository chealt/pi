import { SESSION_ID_PATTERN } from "@chealt/harness-store/interface";
import { SYNC_PREFIX, sameEntry } from "./protocol.js";

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * An in-memory sync server: the reference implementation of the protocol
 * in `protocol.js`, used as the fake server in tests and as the spec the
 * cloud server (#24) follows. A `fetch(Request) => Response` handler.
 */
const createMemorySyncServer = ({ token, pageSize = 500 } = {}) => {
  const sessions = new Map();

  const fetch = async (request) => {
    if (token !== undefined && request.headers.get("authorization") !== `Bearer ${token}`) {
      return json(401, { error: "unauthorized" });
    }
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${SYNC_PREFIX}/`)) {
      return json(404, { error: "not found" });
    }
    const [rawId, resource, ...rest] = url.pathname.slice(SYNC_PREFIX.length + 1).split("/");
    const id = decodeURIComponent(rawId);
    if (!SESSION_ID_PATTERN.test(id) || rest.length > 0) {
      return json(404, { error: "not found" });
    }
    const session = sessions.get(id);

    if (resource === undefined && request.method === "GET") {
      if (session === undefined) {
        return json(404, { error: "unknown session" });
      }
      return json(200, {
        sequence: session.entries.length,
        lastEntryId: session.entries.at(-1)?.id,
        metadata: session.metadata,
      });
    }

    if (resource === "entries" && request.method === "GET") {
      const entries = session?.entries ?? [];
      const from = Number(url.searchParams.get("from") ?? 0);
      return json(200, {
        from,
        entries: entries.slice(from, from + pageSize),
        sequence: entries.length,
        metadata: session?.metadata,
      });
    }

    if (resource === "entries" && request.method === "POST") {
      const body = await request.json().catch(() => undefined);
      if (!Number.isInteger(body?.from) || body.from < 0 || !Array.isArray(body.entries)) {
        return json(400, { error: "expected { from, entries, metadata }" });
      }
      const current = session ?? { entries: [], metadata: undefined };
      const { from, entries } = body;
      if (from > current.entries.length) {
        return json(409, { code: "gap", sequence: current.entries.length, error: "gap" });
      }
      const overlap = Math.min(entries.length, current.entries.length - from);
      for (let i = 0; i < overlap; i += 1) {
        if (!sameEntry(current.entries[from + i], entries[i])) {
          return json(409, { code: "conflict", sequence: from + i, error: "diverging entry" });
        }
      }
      current.entries.push(...entries.slice(Math.max(0, overlap)));
      current.metadata = body.metadata ?? current.metadata;
      sessions.set(id, current);
      return json(200, { sequence: current.entries.length });
    }

    return json(405, { error: "method not allowed" });
  };

  return { fetch, sessions };
};

export { createMemorySyncServer };
