import { needsResume, openDurableHarness, validateHarnessConfig } from "@chealt/harness-core";
import {
  QUESTION_DISMISSED_ENTRY,
  artifactEventsFromEntries,
  artifactsFromEntries,
  waitsForUser,
  usageFromEntries,
} from "@chealt/harness-store";
import { MemorySessionStore, SESSION_ID_PATTERN } from "@chealt/harness-store/interface";
import { ObservableSessionStore } from "./observable-store.js";

const HEARTBEAT_MS = 15_000;

/** Route segments under `/sessions` that a session id cannot use. */
const RESERVED_SESSION_IDS = new Set(["events"]);

/** Agent events the stream forwards, so the UI can render a run live. */
const STREAMED_EVENTS = new Set([
  "agent_start",
  "agent_end",
  "turn_start",
  "turn_end",
  "message_start",
  "message_update",
  "message_end",
  "tool_execution_start",
  "tool_execution_update",
  "tool_execution_end",
  "compaction_start",
  "compaction_end",
  "auto_retry_start",
  "auto_retry_end",
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });

const readJson = async (request) => {
  const text = await request.text();
  if (text.trim() === "") {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "The request body is not valid JSON");
  }
};

const badRequest = async (action) => {
  try {
    return await action();
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }
    throw new HttpError(400, error.message);
  }
};

/** An agent event without the parts the store or other events already carry. */
const streamedEvent = (event) => {
  if (event.type === "message_update") {
    const { message: _message, ...rest } = event;
    return rest;
  }
  if (event.type === "agent_end") {
    return { type: event.type };
  }
  return event;
};

const sseFrame = ({ id, event, data }) =>
  `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

const modelSummary = (model, available) => ({
  id: `${model.provider}/${model.id}`,
  provider: model.provider,
  model: model.id,
  name: model.name ?? model.id,
  reasoning: model.reasoning === true,
  available,
});

/**
 * The harness session API as a runtime-agnostic `fetch(Request) => Response`
 * handler. Serve it with `Bun.serve` (see `@chealt/harness-server/bun`) or
 * from a Cloudflare Worker.
 *
 * Options:
 * - `store` (required): the `SessionStore` sessions live in.
 * - `cwd` (required): the working directory of new sessions that do not
 *   name one.
 * - `token`: when set, every request needs `Authorization: Bearer <token>`
 *   (or `?token=<token>`, for `EventSource`).
 * - `configDefaults`: the harness config file's contents.
 * - `harnessOptions`: more `openDurableHarness` options for every session
 *   (`modelRuntime`, `agentDir`, `settingsManager`, …).
 * - `openHarness`: replaces `openDurableHarness` from `@chealt/harness-core`.
 * - `allowOrigin`: an origin to allow with CORS.
 * - `onError(error)`: called when a background run fails.
 */
const createHarnessHandler = (options = {}) => {
  if (options.store === undefined) {
    throw new Error("createHarnessHandler needs a store");
  }
  if (typeof options.cwd !== "string" || options.cwd === "") {
    throw new Error("createHarnessHandler needs a cwd");
  }
  // A store that's observable already (the TUI's, shared with its local
  // UI) is used as it is, so the server sees the entries written around it.
  const store =
    options.store instanceof ObservableSessionStore
      ? options.store
      : new ObservableSessionStore(options.store);
  const openHarness = options.openHarness ?? openDurableHarness;
  const harnessOptions = options.harnessOptions ?? {};
  // Harnesses close their store when they close; the server's store
  // outlives them, so they get a view whose close() does nothing.
  const harnessStore = {
    read: (id) => store.read(id),
    write: (id, entries) => store.write(id, entries),
    append: (id, entry) => store.append(id, entry),
    list: () => store.list(),
    close: () => {},
  };
  const sessions = new Map();
  const streams = new Set();
  // Listeners of `GET /sessions/events`, called with a session id whenever
  // its list item may have changed.
  const listListeners = new Set();
  const sessionChanged = (id) => {
    for (const listener of listListeners) {
      try {
        listener(id);
      } catch {
        // A broken list stream must not stop the session from running.
      }
    }
  };
  const unsubscribeList = store.subscribe((id) => sessionChanged(id));
  let probe;
  let closed = false;

  const sessionState = (id) => {
    let state = sessions.get(id);
    if (state === undefined) {
      state = { harness: undefined, opening: undefined, running: undefined, listeners: new Set() };
      sessions.set(id, state);
    }
    return state;
  };

  const broadcast = (id, frame) => {
    for (const listener of sessions.get(id)?.listeners ?? []) {
      listener(frame);
    }
  };

  const attach = (harness) => {
    const state = sessionState(harness.sessionId);
    state.harness = harness;
    sessionChanged(harness.sessionId);
    state.unsubscribe = harness.session.subscribe((event) => {
      if (STREAMED_EVENTS.has(event.type)) {
        broadcast(harness.sessionId, { event: "agent", data: streamedEvent(event) });
      }
    });
    return harness;
  };

  const open = (overrides) =>
    openHarness({
      ...harnessOptions,
      configDefaults: options.configDefaults,
      ...overrides,
      store: harnessStore,
    });

  const header = (id) => {
    if (typeof id !== "string" || !SESSION_ID_PATTERN.test(id)) {
      return undefined;
    }
    const entries = store.read(id);
    return entries?.[0]?.type === "session" ? entries[0] : undefined;
  };

  /** The open harness of a stored session, opening it on first use. */
  const harnessFor = async (id) => {
    const state = sessions.get(id);
    if (state?.harness !== undefined) {
      return state.harness;
    }
    if (state?.opening !== undefined) {
      return state.opening;
    }
    const sessionHeader = header(id);
    if (sessionHeader === undefined) {
      throw new HttpError(404, `No session ${id}`);
    }
    const opening = sessionState(id);
    opening.opening = open({ cwd: sessionHeader.cwd || options.cwd, sessionId: id })
      .then(attach)
      .finally(() => {
        opening.opening = undefined;
      });
    return opening.opening;
  };

  const isRunning = (id) => {
    const state = sessions.get(id);
    return state?.running !== undefined || state?.harness?.session.isStreaming === true;
  };

  const run = (id, harness, action) => {
    if (isRunning(id)) {
      throw new HttpError(409, `Session ${id} is already running`);
    }
    const state = sessionState(id);
    broadcast(id, { event: "status", data: { running: true } });
    state.running = (async () => {
      // Wait a microtask, so `state.running` is assigned before listeners
      // read `isRunning` and a synchronous throw from `action` can't finish
      // the run before that assignment.
      await undefined;
      sessionChanged(id);
      try {
        return await action(harness);
      } catch (error) {
        broadcast(id, { event: "error", data: { message: error.message } });
        options.onError?.(error);
        return undefined;
      } finally {
        state.running = undefined;
        broadcast(id, { event: "status", data: { running: false } });
        sessionChanged(id);
      }
    })();
    return state.running;
  };

  /** A throwaway harness that tells what models and tools there are. */
  const probeHarness = () => {
    probe ??= openHarness({
      ...harnessOptions,
      cwd: options.cwd,
      store: new MemorySessionStore(),
    }).catch((error) => {
      probe = undefined;
      throw error;
    });
    return probe;
  };

  const modelRuntime = async () =>
    harnessOptions.modelRuntime ?? (await probeHarness()).services.modelRuntime;

  const isWaiting = (id) => !isRunning(id) && waitsForUser(store.read(id));

  const describeSession = async (id) => {
    const harness = await harnessFor(id);
    return {
      id,
      cwd: harness.sessionManager.getCwd(),
      config: harness.getConfig(),
      running: isRunning(id),
      needsResume: !isRunning(id) && needsResume(harness.sessionManager),
      waitingForUser: isWaiting(id),
      entries: store.read(id) ?? [],
    };
  };

  /** The text of a session's first user prompt, or undefined. */
  const firstPrompt = (id) => {
    const entry = (store.read(id) ?? []).find(
      (item) => item?.type === "message" && item.message?.role === "user"
    );
    const content = entry?.message.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content
              .filter((block) => block?.type === "text")
              .map((block) => block.text)
              .join("\n")
          : "";
    return text.trim() === "" ? undefined : text.trim();
  };

  /**
   * What a session recorded it produced and used, and whether it waits
   * for its user's answer, as synced metadata carries them: `{ artifacts?,
   * artifactEvents?, waitingForUser?, usage? }`, each left out when empty,
   * or undefined when it has none.
   */
  const listMetadata = (id) => {
    const entries = store.read(id) ?? [];
    const artifacts = artifactsFromEntries(entries);
    const artifactEvents = artifactEventsFromEntries(entries);
    const usage = usageFromEntries(entries);
    const metadata = {
      ...(Object.values(artifacts).some((list) => list.length > 0) ? { artifacts } : {}),
      ...(artifactEvents.length > 0 ? { artifactEvents } : {}),
      ...(isWaiting(id) ? { waitingForUser: true } : {}),
      ...(usage === undefined ? {} : { usage }),
    };
    return Object.keys(metadata).length > 0 ? metadata : undefined;
  };

  /** A session's item in `GET /sessions`, or undefined when it has no header. */
  const listItem = (id) => {
    const sessionHeader = header(id);
    if (sessionHeader === undefined) {
      return undefined;
    }
    const metadata = listMetadata(id);
    return {
      id,
      cwd: sessionHeader.cwd,
      timestamp: sessionHeader.timestamp,
      prompt: firstPrompt(id),
      open: sessions.get(id)?.harness !== undefined,
      running: isRunning(id),
      ...(metadata ? { metadata } : {}),
    };
  };

  const listSessions = () =>
    store
      .list()
      .map(listItem)
      .filter((session) => session !== undefined);

  const createSession = async (request) => {
    const body = await readJson(request);
    const { cwd = options.cwd, id, ...config } = body ?? {};
    if (typeof cwd !== "string" || cwd === "") {
      throw new HttpError(400, "cwd must be a path");
    }
    if (id !== undefined) {
      if (typeof id !== "string" || !SESSION_ID_PATTERN.test(id)) {
        throw new HttpError(400, "id must be a session id");
      }
      if (RESERVED_SESSION_IDS.has(id)) {
        throw new HttpError(400, `id ${JSON.stringify(id)} is reserved`);
      }
      if (store.read(id) !== undefined || sessions.get(id)?.opening !== undefined) {
        throw new HttpError(409, `Session ${id} already exists`);
      }
    }
    const harness = await badRequest(async () =>
      attach(
        await open({ cwd, sessionId: id, config: validateHarnessConfig(config, "session config") })
      )
    );
    return json(await describeSession(harness.sessionId), 201);
  };

  const configureSession = async (id, request) => {
    const harness = await harnessFor(id);
    if (isRunning(id)) {
      throw new HttpError(409, "Change the config between turns, not during one");
    }
    const update = await readJson(request);
    const config = await badRequest(() => harness.configure(update));
    broadcast(id, { event: "config", data: config });
    return json(config);
  };

  const promptSession = async (id, request) => {
    const body = await readJson(request);
    if (typeof body?.text !== "string" || body.text === "") {
      throw new HttpError(400, "text must be a non-empty string");
    }
    const harness = await harnessFor(id);
    run(id, harness, (open) => open.prompt(body.text));
    return json({ id, running: true }, 202);
  };

  const resumeSession = async (id) => {
    const harness = await harnessFor(id);
    run(id, harness, (open) => open.resume());
    return json({ id, running: true }, 202);
  };

  const abortSession = async (id) => {
    const harness = await harnessFor(id);
    await harness.session.abort();
    await sessions.get(id)?.running;
    return json({ id, running: isRunning(id) });
  };

  /** Stop waiting for an answer to the session's question; a later one waits again. */
  const dismissQuestion = async (id) => {
    const harness = await harnessFor(id);
    if (isWaiting(id)) {
      harness.sessionManager.appendCustomEntry(QUESTION_DISMISSED_ENTRY, {});
    }
    return json({ id, waitingForUser: isWaiting(id) });
  };

  /**
   * Server-sent events for one session. Committed entries carry their index
   * in the session log as the event id; on reconnect, `Last-Event-ID` (or
   * `?lastEventId=`) replays the entries after it from the store. Live
   * agent events (deltas, tool calls) carry no id, as the store has them.
   */
  const streamSession = (id, request, url) => {
    if (header(id) === undefined) {
      throw new HttpError(404, `No session ${id}`);
    }
    const lastEventId = Number.parseInt(
      request.headers.get("last-event-id") ?? url.searchParams.get("lastEventId") ?? "-1",
      10
    );
    const encoder = new TextEncoder();
    let cleanup;
    const body = new ReadableStream({
      start(controller) {
        let lastSent = Number.isNaN(lastEventId) ? -1 : lastEventId;
        const send = (frame) => {
          try {
            controller.enqueue(encoder.encode(sseFrame(frame)));
          } catch {
            cleanup?.();
          }
        };
        const sendEntry = (index, entry) => {
          if (index > lastSent) {
            lastSent = index;
            send({ id: index, event: "entry", data: entry });
          }
        };
        const unsubscribeStore = store.subscribe((sessionId, index, entry) => {
          if (sessionId === id) {
            sendEntry(index, entry);
          }
        });
        const listeners = sessionState(id).listeners;
        listeners.add(send);
        controller.enqueue(encoder.encode("retry: 1000\n\n"));
        for (const [index, entry] of (store.read(id) ?? []).entries()) {
          sendEntry(index, entry);
        }
        send({ event: "status", data: { running: isRunning(id) } });
        const heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(": ping\n\n"));
          } catch {
            cleanup?.();
          }
        }, HEARTBEAT_MS);
        const stream = {
          close: () => {
            cleanup();
            try {
              controller.close();
            } catch {
              // Already closed by the client.
            }
          },
        };
        cleanup = () => {
          clearInterval(heartbeat);
          unsubscribeStore();
          listeners.delete(send);
          streams.delete(stream);
        };
        streams.add(stream);
        request.signal?.addEventListener("abort", () => stream.close());
      },
      cancel() {
        cleanup?.();
      },
    });
    return new Response(body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      },
    });
  };

  /**
   * Server-sent events for the session list: a `session` event with a
   * session's list item (as `GET /sessions` returns it) when the session is
   * created, gets entries, is opened or starts or stops running. Items that
   * didn't change since the stream last sent them are skipped.
   */
  const streamSessionList = (request) => {
    const encoder = new TextEncoder();
    let cleanup;
    const body = new ReadableStream({
      start(controller) {
        const sent = new Map();
        const write = (text) => {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup?.();
          }
        };
        const listener = (id) => {
          const item = listItem(id);
          if (item === undefined) {
            return;
          }
          const data = JSON.stringify(item);
          if (sent.get(id) === data) {
            return;
          }
          sent.set(id, data);
          write(sseFrame({ event: "session", data: item }));
        };
        listListeners.add(listener);
        write("retry: 1000\n\n");
        const heartbeat = setInterval(() => write(": ping\n\n"), HEARTBEAT_MS);
        const stream = {
          close: () => {
            cleanup();
            try {
              controller.close();
            } catch {
              // Already closed by the client.
            }
          },
        };
        cleanup = () => {
          clearInterval(heartbeat);
          listListeners.delete(listener);
          streams.delete(stream);
        };
        streams.add(stream);
        request.signal?.addEventListener("abort", () => stream.close());
      },
      cancel() {
        cleanup?.();
      },
    });
    return new Response(body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      },
    });
  };

  const listModels = async () => {
    const runtime = await modelRuntime();
    // Every chat model, flagged with whether it has credentials, so the UI
    // can offer the usable ones first and explain the rest.
    const available = new Set(
      (await runtime.getAvailable()).map((model) => `${model.provider}/${model.id}`)
    );
    return json(
      runtime
        .getAllModels()
        .filter((model) => model.type === undefined || model.type === "chat")
        .map((model) => modelSummary(model, available.has(`${model.provider}/${model.id}`)))
    );
  };

  const listTools = async () => {
    const harness = await probeHarness();
    const active = new Set(harness.session.getActiveToolNames());
    return json(
      harness.session.getAllTools().map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        default: active.has(tool.name),
      }))
    );
  };

  const authorized = (request, url) => {
    if (options.token === undefined) {
      return true;
    }
    const header = request.headers.get("authorization");
    return header === `Bearer ${options.token}` || url.searchParams.get("token") === options.token;
  };

  const corsHeaders = () =>
    options.allowOrigin === undefined
      ? {}
      : {
          "access-control-allow-origin": options.allowOrigin,
          "access-control-allow-headers": "authorization, content-type, last-event-id",
          "access-control-allow-methods": "GET, POST, PATCH, OPTIONS",
        };

  const route = async (request, url) => {
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const method = request.method;
    const [resource, id, action, extra] = parts;
    if (extra !== undefined) {
      throw new HttpError(404, "Not found");
    }
    if (resource === "models" && id === undefined && method === "GET") {
      return listModels();
    }
    if (resource === "tools" && id === undefined && method === "GET") {
      return listTools();
    }
    if (resource !== "sessions") {
      throw new HttpError(404, "Not found");
    }
    if (id === undefined) {
      if (method === "GET") {
        return json(listSessions());
      }
      if (method === "POST") {
        return createSession(request);
      }
      throw new HttpError(405, "Method not allowed");
    }
    if (id === "events" && action === undefined) {
      if (method === "GET") {
        return streamSessionList(request);
      }
      throw new HttpError(405, "Method not allowed");
    }
    const routes = {
      "GET ": () => describeSession(id).then((session) => json(session)),
      "PATCH config": () => configureSession(id, request),
      "POST prompt": () => promptSession(id, request),
      "POST resume": () => resumeSession(id),
      "POST abort": () => abortSession(id),
      "POST dismiss": () => dismissQuestion(id),
      "GET events": () => streamSession(id, request, url),
    };
    const handler = routes[`${method} ${action ?? ""}`];
    if (handler === undefined) {
      throw new HttpError(404, "Not found");
    }
    return handler();
  };

  const fetch = async (request) => {
    const url = new URL(request.url);
    const cors = corsHeaders();
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (!authorized(request, url)) {
      return json({ error: "Unauthorized" }, 401, cors);
    }
    if (closed) {
      return json({ error: "The server is closing" }, 503, cors);
    }
    try {
      const response = await route(request, url);
      for (const [name, value] of Object.entries(cors)) {
        response.headers.set(name, value);
      }
      return response;
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) {
        options.onError?.(error);
      }
      return json({ error: error.message }, status, cors);
    }
  };

  /** Wait for a session's background run, if any, to finish. */
  const idle = async (id) => {
    await sessions.get(id)?.running;
  };

  /** Close event streams and harnesses; the store stays open. */
  const close = async () => {
    closed = true;
    unsubscribeList();
    for (const stream of streams) {
      stream.close();
    }
    const harnesses = [];
    for (const state of sessions.values()) {
      await state.opening?.catch(() => undefined);
      if (state.harness !== undefined) {
        state.unsubscribe?.();
        harnesses.push(state.harness);
      }
    }
    if (probe !== undefined) {
      harnesses.push(await probe.catch(() => undefined));
    }
    for (const harness of harnesses.filter(Boolean)) {
      await harness.session.abort().catch(() => undefined);
      await harness.close();
    }
    sessions.clear();
  };

  return { fetch, idle, close, store };
};

export { createHarnessHandler };
