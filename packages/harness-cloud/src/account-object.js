const HEARTBEAT_MS = 15_000;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

/**
 * One Durable Object per owner (named by the owner, e.g. `user:alice` or
 * `github:chealt`) that fans session list changes out to that owner's open
 * streams. It stores nothing: the Worker notifies it after it indexes a push,
 * with the session's list item (as `GET /v1/sessions` returns it, so
 * end-to-end encrypted sessions carry only their plaintext metadata). The
 * Worker has already authorized the request; this object only speaks an
 * internal protocol:
 *
 * - `POST /notify` with `{ session }` → forwards it to open streams as a
 *   `session` event, `{ delivered }`.
 * - `GET /events` → server-sent `session` events, live from the next notify.
 */
class AccountObject {
  #streams = new Set();

  async fetch(request) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    if (route === "POST /notify") {
      return this.#notify(request);
    }
    if (route === "GET /events") {
      return this.#events(request);
    }
    return json({ error: "not found" }, 404);
  }

  async #notify(request) {
    const body = await request.json().catch(() => undefined);
    if (typeof body?.session?.id !== "string") {
      return json({ error: "expected { session: { id, … } }" }, 400);
    }
    const frame = `event: session\ndata: ${JSON.stringify(body.session)}\n\n`;
    for (const send of this.#streams) {
      send(frame);
    }
    return json({ delivered: this.#streams.size });
  }

  #events(request) {
    const encoder = new TextEncoder();
    const streams = this.#streams;
    let cleanup;
    const body = new ReadableStream({
      start(controller) {
        const send = (text) => {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup?.();
          }
        };
        send("retry: 1000\n\n");
        streams.add(send);
        const heartbeat = setInterval(() => send(": ping\n\n"), HEARTBEAT_MS);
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

export { AccountObject };
