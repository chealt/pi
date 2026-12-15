import { isRunning } from "./running.js";
import { PushError, SessionLog } from "./session-log.js";

const HEARTBEAT_MS = 15_000;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const sseFrame = ({ id, event, data }) =>
  `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * One Durable Object per session (named `<owner>/<session id>` by the
 * Worker), storing the log in its SQLite storage. The Worker has already
 * authorized the request; this object only speaks an internal protocol:
 *
 * - `GET /status` → the sync status, `404` when the session is new.
 * - `GET /entries?from=<n>` → a page.
 * - `POST /entries` with `{ from, entries, metadata }` → `{ sequence, metadata, header }`.
 * - `GET /all` → `{ entries, metadata }`.
 * - `POST /agent-events` with `{ events }` → forwards in-progress agent events
 *   (deltas, tool calls) to connected streams as `agent` events, unstored.
 * - `GET /events` → server-sent events: every entry with its sequence as the
 *   event id (replaying after `Last-Event-ID`), live as pushes arrive.
 */
class SessionObject {
  #log;
  #streams = new Set();

  constructor(ctx, _env, { pageSize } = {}) {
    this.#log = new SessionLog(ctx.storage.sql, { pageSize });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    if (route === "GET /status") {
      const status = this.#log.status();
      return status === undefined ? json({ error: "unknown session" }, 404) : json(status);
    }
    if (route === "GET /entries") {
      const from = Number(url.searchParams.get("from") ?? 0);
      if (!Number.isInteger(from) || from < 0) {
        return json({ error: "from must be a sequence" }, 400);
      }
      return json(this.#log.page(from));
    }
    if (route === "GET /all") {
      return json({ entries: this.#log.all(), metadata: this.#log.metadata });
    }
    if (route === "POST /entries") {
      return this.#push(request);
    }
    if (route === "POST /agent-events") {
      return this.#agentEvents(request);
    }
    if (route === "GET /events") {
      return this.#events(request, url);
    }
    return json({ error: "not found" }, 404);
  }

  async #push(request) {
    const body = await request.json().catch(() => undefined);
    if (!Number.isInteger(body?.from) || body.from < 0 || !Array.isArray(body.entries)) {
      return json({ error: "expected { from, entries, metadata }" }, 400);
    }
    try {
      const before = isRunning(this.#log.metadata, this.#log.pushedAt);
      const { sequence, appended } = this.#log.push(body.from, body.entries, body.metadata);
      for (const { sequence: id, entry } of appended) {
        for (const send of this.#streams) {
          send({ id, event: "entry", data: entry });
        }
      }
      const metadata = this.#log.metadata;
      // A push without entries can still end the session (status: idle).
      const running = isRunning(metadata, this.#log.pushedAt);
      if (appended.length > 0 || running !== before) {
        for (const send of this.#streams) {
          send({ event: "status", data: { running } });
        }
      }
      return json({ sequence, metadata, header: this.#log.page(0, 1).entries[0] });
    } catch (error) {
      if (error instanceof PushError) {
        return json({ code: error.code, sequence: error.sequence, error: error.message }, 409);
      }
      throw error;
    }
  }

  async #agentEvents(request) {
    const body = await request.json().catch(() => undefined);
    if (!Array.isArray(body?.events) || body.events.some((e) => typeof e?.type !== "string")) {
      return json({ error: "expected { events: [{ type, … }] }" }, 400);
    }
    for (const data of body.events) {
      for (const send of this.#streams) {
        send({ event: "agent", data });
      }
    }
    return json({ forwarded: body.events.length });
  }

  #events(request, url) {
    const lastEventId = Number.parseInt(
      request.headers.get("last-event-id") ?? url.searchParams.get("lastEventId") ?? "-1",
      10
    );
    const encoder = new TextEncoder();
    const streams = this.#streams;
    const log = this.#log;
    let cleanup;
    const body = new ReadableStream({
      start(controller) {
        let lastSent = Number.isNaN(lastEventId) ? -1 : lastEventId;
        let running = isRunning(log.metadata, log.pushedAt);
        const write = (text) => {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup?.();
          }
        };
        const send = (frame) => {
          if (frame.id !== undefined) {
            if (frame.id <= lastSent) {
              return;
            }
            lastSent = frame.id;
          }
          if (frame.event === "status") {
            running = frame.data.running;
          }
          write(sseFrame(frame));
        };
        write("retry: 1000\n\n");
        log.all().forEach((entry, id) => send({ id, event: "entry", data: entry }));
        send({ event: "status", data: { running } });
        streams.add(send);
        const heartbeat = setInterval(() => {
          // A session goes quiet without another push, so tell open streams.
          if (running && !isRunning(log.metadata, log.pushedAt)) {
            send({ event: "status", data: { running: false } });
          }
          write(": ping\n\n");
        }, HEARTBEAT_MS);
        cleanup = () => {
          clearInterval(heartbeat);
          streams.delete(send);
        };
        request.signal?.addEventListener("abort", () => {
          cleanup();
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        });
      },
      cancel() {
        cleanup?.();
      },
    });
    return new Response(body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
      },
    });
  }
}

export { SessionObject };
