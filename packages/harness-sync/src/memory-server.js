import { SESSION_ID_PATTERN } from "@chealt/harness-store/interface";
import { ACCESS_KINDS, ACCESS_PREFIX, SYNC_PREFIX, sameEntry } from "./protocol.js";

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
  // snapshotId -> Map<"kind:id", { snapshotId, recipientId | groupId, ciphertext }>
  const access = new Map();

  const handleAccess = async (request, url) => {
    const parts = url.pathname
      .slice(ACCESS_PREFIX.length + 1)
      .split("/")
      .map(decodeURIComponent);
    const [snapshotId, kind, targetId, ...rest] = parts;
    if (!SESSION_ID_PATTERN.test(snapshotId ?? "") || rest.length > 0) {
      return json(404, { error: "not found" });
    }
    const entries = access.get(snapshotId);
    if (kind === undefined) {
      if (request.method !== "GET") {
        return json(405, { error: "method not allowed" });
      }
      return json(200, { entries: [...(entries?.values() ?? [])] });
    }
    const field = Object.hasOwn(ACCESS_KINDS, kind) ? ACCESS_KINDS[kind] : undefined;
    if (field === undefined || !SESSION_ID_PATTERN.test(targetId ?? "")) {
      return json(404, { error: "not found" });
    }
    const key = `${kind}:${targetId}`;
    if (request.method === "PUT") {
      const body = await request.json().catch(() => undefined);
      if (typeof body?.ciphertext !== "string" || body.ciphertext.length === 0) {
        return json(400, { error: "expected { ciphertext }" });
      }
      const stored = { snapshotId, [field]: targetId, ciphertext: body.ciphertext };
      const map = entries ?? new Map();
      map.set(key, stored);
      access.set(snapshotId, map);
      return json(200, stored);
    }
    if (request.method === "DELETE") {
      const deleted = entries?.delete(key) ?? false;
      if (entries?.size === 0) {
        access.delete(snapshotId);
      }
      return json(200, { deleted });
    }
    return json(405, { error: "method not allowed" });
  };

  const fetch = async (request) => {
    if (token !== undefined && request.headers.get("authorization") !== `Bearer ${token}`) {
      return json(401, { error: "unauthorized" });
    }
    const url = new URL(request.url);
    if (url.pathname.startsWith(`${ACCESS_PREFIX}/`)) {
      return handleAccess(request, url);
    }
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

  return { fetch, sessions, access };
};

export { createMemorySyncServer };
