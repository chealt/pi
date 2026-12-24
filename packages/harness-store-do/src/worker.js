import { SESSION_ID_PATTERN } from "@chealt/harness-store/interface";

// Not a session id, so it never names a session's object.
const CATALOG_OBJECT = "~catalog";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

/** `GET /runner` and `POST /runner/jobs`: harness-cloud's runner API. */
const runnerRoute = async (request, env, rest, stub) => {
  if (rest === undefined && request.method === "GET") {
    return json({
      runner: "chealt-harness",
      ready:
        (env.HARNESS_CLOUD !== undefined || Boolean(env.HARNESS_CLOUD_URL)) &&
        Boolean(env.HARNESS_RUNNER_TOKEN),
    });
  }
  if (rest !== "jobs" || request.method !== "POST") {
    return json({ error: "Not found" }, 404);
  }
  const body = await request.json().catch(() => undefined);
  const { jobId, sessionId } = body ?? {};
  if (typeof jobId !== "string" || jobId === "" || typeof sessionId !== "string") {
    return json({ error: "expected { jobId, sessionId }" }, 400);
  }
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    return json({ error: "sessionId must be a session id" }, 400);
  }
  return stub(sessionId).fetch(
    new Request(new URL("/runner/jobs", request.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId, sessionId }),
    })
  );
};

/**
 * The Worker in front of the `HarnessObject`s: it checks the bearer token
 * and sends each session's requests to that session's Durable Object, so
 * the session API is the `harness-server` one.
 *
 * - `POST /sessions` picks a session id and creates the session in a new
 *   object.
 * - `/sessions/<id>` and below go to the session's object.
 * - `GET /models` and `GET /tools` go to a shared object.
 * - `GET /runner` answers `{ runner: "chealt-harness", ready }`, so
 *   harness-cloud can check a runner registration's URL and token, and
 *   `POST /runner/jobs` `{ jobId, sessionId }` hands a harness-cloud job to
 *   the session's object, which continues it (`ready`: the Worker has the
 *   `HARNESS_CLOUD` binding or a `HARNESS_CLOUD_URL`, and a
 *   `HARNESS_RUNNER_TOKEN`).
 * - `GET /sessions` is not served: objects do not know about each other.
 *   List sessions on harness-cloud, which every object syncs to.
 *
 * Options: `binding` (default `HARNESS`), the Durable Object namespace in
 * `env`; `tokenVar` (default `HARNESS_TOKEN`), the secret every request needs
 * as `Authorization: Bearer <token>` (or `?token=`); without it every request
 * is refused.
 */
const createHarnessWorker = ({ binding = "HARNESS", tokenVar = "HARNESS_TOKEN" } = {}) => ({
  async fetch(request, env) {
    const url = new URL(request.url);
    const token = env[tokenVar];
    const presented =
      request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ??
      url.searchParams.get("token");
    if (!token || presented !== token) {
      return json({ error: "Unauthorized" }, 401);
    }
    const namespace = env[binding];
    const stub = (name) => namespace.get(namespace.idFromName(name));
    const [resource, rawId] = url.pathname.split("/").filter(Boolean);
    if (resource === "runner") {
      return runnerRoute(request, env, rawId, stub);
    }
    if ((resource === "models" || resource === "tools") && rawId === undefined) {
      return stub(CATALOG_OBJECT).fetch(request);
    }
    if (resource !== "sessions") {
      return json({ error: "Not found" }, 404);
    }
    if (rawId === undefined) {
      if (request.method !== "POST") {
        return json({ error: "List sessions on harness-cloud" }, 405);
      }
      const body = await request.json().catch(() => undefined);
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return json({ error: "The request body must be a JSON object" }, 400);
      }
      const id = body.id ?? crypto.randomUUID();
      if (typeof id !== "string" || !SESSION_ID_PATTERN.test(id)) {
        return json({ error: "id must be a session id" }, 400);
      }
      return stub(id).fetch(
        new Request(request.url, {
          method: "POST",
          headers: request.headers,
          body: JSON.stringify({ ...body, id }),
        })
      );
    }
    const id = decodeURIComponent(rawId);
    if (!SESSION_ID_PATTERN.test(id)) {
      return json({ error: "Not found" }, 404);
    }
    return stub(id).fetch(request);
  },
});

export { createHarnessWorker };
