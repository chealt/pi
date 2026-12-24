import { describe, expect, test } from "bun:test";
import { createHarnessWorker } from "../src/worker.js";

const setup = () => {
  const calls = [];
  const HARNESS = {
    idFromName: (name) => name,
    get: (name) => ({
      fetch: async (request) => {
        calls.push({
          name,
          method: request.method,
          path: new URL(request.url).pathname,
          body: await request.text(),
        });
        return new Response("{}");
      },
    }),
  };
  const worker = createHarnessWorker();
  const send = (method, path, body, token = "secret") =>
    worker.fetch(
      new Request(`https://harness${path}`, {
        method,
        headers: token === null ? {} : { authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { HARNESS, HARNESS_TOKEN: "secret" }
    );
  return { calls, send };
};

describe("createHarnessWorker", () => {
  test("needs the token", async () => {
    const { calls, send } = setup();
    expect((await send("GET", "/sessions/s1", undefined, null)).status).toBe(401);
    expect((await send("GET", "/sessions/s1", undefined, "wrong")).status).toBe(401);
    const unset = await createHarnessWorker().fetch(new Request("https://harness/models"), {});
    expect(unset.status).toBe(401);
    expect(calls).toEqual([]);
  });

  test("creates a session in its own object", async () => {
    const { calls, send } = setup();
    await send("POST", "/sessions", { model: "faux/plain" });
    await send("POST", "/sessions", { id: "chosen" });
    const [picked, chosen] = calls;
    const { id } = JSON.parse(picked.body);
    expect(picked).toMatchObject({ name: id, method: "POST", path: "/sessions" });
    expect(JSON.parse(picked.body)).toEqual({ model: "faux/plain", id });
    expect(chosen.name).toBe("chosen");
    expect((await send("POST", "/sessions", { id: "../x" })).status).toBe(400);
    expect((await send("POST", "/sessions", [1])).status).toBe(400);
  });

  test("routes a session's requests to its object, and the catalog to a shared one", async () => {
    const { calls, send } = setup();
    await send("POST", "/sessions/s1/prompt", { text: "hi" });
    await send("GET", "/models");
    await send("GET", "/tools");
    expect(calls.map(({ name, path }) => [name, path])).toEqual([
      ["s1", "/sessions/s1/prompt"],
      ["~catalog", "/models"],
      ["~catalog", "/tools"],
    ]);
    expect((await send("GET", "/sessions")).status).toBe(405);
    expect((await send("GET", "/other")).status).toBe(404);
    expect((await send("GET", "/sessions/~x")).status).toBe(404);
  });

  test("answers harness-cloud's runner check and hands jobs to the session's object", async () => {
    const { calls, send } = setup();
    const check = await send("GET", "/runner");
    expect(await check.json()).toEqual({ runner: "chealt-harness", ready: false });
    const ready = async (env) => {
      const request = new Request("https://harness/runner", {
        headers: { authorization: "Bearer secret" },
      });
      const answer = await createHarnessWorker().fetch(request, {
        HARNESS_TOKEN: "secret",
        ...env,
      });
      return (await answer.json()).ready;
    };
    const HARNESS_CLOUD_URL = "https://cloud.example.dev";
    expect(await ready({ HARNESS_CLOUD_URL })).toBe(false);
    expect(await ready({ HARNESS_RUNNER_TOKEN: "r" })).toBe(false);
    expect(await ready({ HARNESS_CLOUD_URL, HARNESS_RUNNER_TOKEN: "r" })).toBe(true);
    expect((await send("GET", "/runner", undefined, "wrong")).status).toBe(401);
    await send("POST", "/runner/jobs", { jobId: "j1", sessionId: "s1", extra: 1 });
    expect(calls).toEqual([
      {
        name: "s1",
        method: "POST",
        path: "/runner/jobs",
        body: JSON.stringify({ jobId: "j1", sessionId: "s1" }),
      },
    ]);
    expect((await send("POST", "/runner/jobs", { jobId: "j1", sessionId: "../x" })).status).toBe(
      400
    );
    expect((await send("POST", "/runner/jobs", { sessionId: "s1" })).status).toBe(400);
    expect((await send("GET", "/runner/jobs")).status).toBe(404);
  });
});
