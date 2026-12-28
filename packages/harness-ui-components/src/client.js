/**
 * A small client for the harness server API (`@chealt/harness-server`):
 * JSON requests and a session event stream that reconnects without losing
 * entries.
 */

class HarnessApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "HarnessApiError";
    this.status = status;
  }
}

const EVENT_TYPES = ["entry", "agent", "status", "config", "error"];

/**
 * Options: `baseUrl` (required), `token`, `fetch`, `EventSource`, and
 * `retryDelay(attempt) => ms` for stream reconnects.
 */
const createHarnessClient = (options) => {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const EventSourceImpl = options.EventSource ?? globalThis.EventSource;
  const retryDelay = options.retryDelay ?? ((attempt) => Math.min(30_000, 500 * 2 ** attempt));

  const request = async (method, path, body) => {
    const headers = {};
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (options.token !== undefined) {
      headers.authorization = `Bearer ${options.token}`;
    }
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const data = text === "" ? undefined : JSON.parse(text);
    if (!response.ok) {
      throw new HarnessApiError(response.status, data?.error ?? response.statusText);
    }
    return data;
  };

  const session = (id) => `/sessions/${encodeURIComponent(id)}`;

  /**
   * Subscribes to a session's events. `handlers` has `onEntry(entry, index)`,
   * `onAgent`, `onStatus`, `onConfig`, `onError` and `onConnectionChange
   * (connected)`. Resumes after `lastEventId` and, on reconnect, after the
   * last entry seen. Returns `close()`.
   */
  const subscribe = (id, handlers = {}, { lastEventId } = {}) => {
    let lastId = lastEventId;
    let source;
    let timer;
    let attempt = 0;
    let closed = false;

    const dispatch = (type, event) => {
      const data = JSON.parse(event.data);
      if (type === "entry") {
        if (event.lastEventId !== undefined && event.lastEventId !== "") {
          lastId = event.lastEventId;
        }
        handlers.onEntry?.(data, Number(lastId));
      } else {
        handlers[`on${type[0].toUpperCase()}${type.slice(1)}`]?.(data);
      }
    };

    const connect = () => {
      const params = new URLSearchParams();
      if (lastId !== undefined) {
        params.set("lastEventId", String(lastId));
      }
      if (options.token !== undefined) {
        params.set("token", options.token);
      }
      const query = params.size > 0 ? `?${params}` : "";
      source = new EventSourceImpl(`${baseUrl}${session(id)}/events${query}`);
      source.onopen = () => {
        attempt = 0;
        handlers.onConnectionChange?.(true);
      };
      for (const type of EVENT_TYPES) {
        source.addEventListener(type, (event) => {
          // The browser's own `error` events have no data; those are
          // connection errors, handled by `onerror`.
          if (typeof event.data === "string") {
            dispatch(type, event);
          }
        });
      }
      source.onerror = () => {
        handlers.onConnectionChange?.(false);
        // Reconnect ourselves, so `lastEventId` covers what the stream sent.
        source.close();
        if (!closed) {
          timer = setTimeout(connect, retryDelay(attempt));
          attempt += 1;
        }
      };
    };

    connect();
    return {
      close: () => {
        closed = true;
        clearTimeout(timer);
        source.close();
      },
    };
  };

  /**
   * Subscribes to session list changes (`GET /sessions/events`).
   * `handlers` has `onSession(item)`, called with a session's list item
   * (the shape `listSessions` returns) when it's created or changes,
   * `onConnectionChange(connected)`, and `onUnavailable()`, called once when
   * the server refuses the stream before it ever opened (e.g. 404 from a
   * server without it), after which it stops so callers can fall back to
   * polling. Otherwise it reconnects with backoff. Returns `close()`.
   */
  const subscribeSessions = (handlers = {}) => {
    let source;
    let timer;
    let attempt = 0;
    let opened = false;
    let closed = false;

    const connect = () => {
      const query =
        options.token === undefined ? "" : `?${new URLSearchParams({ token: options.token })}`;
      source = new EventSourceImpl(`${baseUrl}/sessions/events${query}`);
      source.onopen = () => {
        opened = true;
        attempt = 0;
        handlers.onConnectionChange?.(true);
      };
      source.addEventListener("session", (event) => {
        handlers.onSession?.(JSON.parse(event.data));
      });
      source.onerror = () => {
        // A refused response (non-200 status or type) closes the source;
        // network errors leave it reconnecting.
        const refused = source.readyState === 2;
        source.close();
        if (closed) {
          return;
        }
        if (refused && !opened) {
          closed = true;
          handlers.onUnavailable?.();
          return;
        }
        handlers.onConnectionChange?.(false);
        timer = setTimeout(connect, retryDelay(attempt));
        attempt += 1;
      };
    };

    connect();
    return {
      close: () => {
        closed = true;
        clearTimeout(timer);
        source.close();
      },
    };
  };

  return {
    /** The sessions; `limit` asks harness-cloud for more than its default 100. */
    listSessions: ({ limit } = {}) =>
      request("GET", limit === undefined ? "/sessions" : `/sessions?limit=${Number(limit)}`),
    createSession: (body = {}) => request("POST", "/sessions", body),
    getSession: (id) => request("GET", session(id)),
    updateConfig: (id, config) => request("PATCH", `${session(id)}/config`, config),
    prompt: (id, text) => request("POST", `${session(id)}/prompt`, { text }),
    resume: (id) => request("POST", `${session(id)}/resume`),
    abort: (id) => request("POST", `${session(id)}/abort`),
    /** Stops the session waiting for an answer to its question. */
    dismiss: (id) => request("POST", `${session(id)}/dismiss`),
    listModels: () => request("GET", "/models"),
    listTools: () => request("GET", "/tools"),
    subscribe,
    subscribeSessions,
  };
};

export { HarnessApiError, createHarnessClient };
