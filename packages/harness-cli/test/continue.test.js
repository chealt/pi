import { describe, expect, test } from "bun:test";
import { MemorySessionStore } from "@chealt/harness-store/interface";
import { continueJob } from "../src/continue.js";

/** A jobs API that records the calls, answering `answers[action]` (a body, or a status and body). */
const jobsApi = (answers = {}) => {
  const calls = [];
  const fetch = async (url, init) => {
    const action = url.split("/").at(-1);
    calls.push({ action, body: JSON.parse(init.body), auth: init.headers.authorization });
    const answer = answers[action] ?? { state: action === "finish" ? "done" : "running" };
    const [status, body] = Array.isArray(answer) ? answer : [200, answer];
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetch };
};

const claim = { id: "j1", sessionId: "s1", prompt: "Fix the tests", heartbeatSeconds: 30 };

const fakeHarness = (events, { fail } = {}) => ({
  resume: async () => events.push("resume"),
  prompt: async (text) => {
    events.push(`prompt ${text}`);
    if (fail !== undefined) {
      throw new Error(fail);
    }
  },
  close: async () => events.push("close"),
});

const run = ({ api, events, fail }) =>
  continueJob({
    jobId: "j1",
    url: "https://cloud.test/",
    token: "chs_runner",
    client: { pull: async (id) => events.push(`pull ${id}`) },
    openStore: () => new MemorySessionStore(),
    openHarness: async ({ sessionId }) => {
      events.push(`open ${sessionId}`);
      return fakeHarness(events, { fail });
    },
    fetch: api.fetch,
    setInterval: () => 1,
    clearInterval: () => {},
  });

describe("continueJob", () => {
  test("claims, pulls, resumes with the prompt, closes and finishes", async () => {
    const api = jobsApi({ claim });
    const events = [];
    expect(await run({ api, events })).toEqual({ state: "done" });
    expect(events).toEqual(["pull s1", "open s1", "resume", "prompt Fix the tests", "close"]);
    expect(api.calls.map(({ action }) => action)).toEqual(["claim", "heartbeat", "finish"]);
    expect(api.calls.at(-1).body).toEqual({ ok: true });
    expect(api.calls[0].auth).toBe("Bearer chs_runner");
  });

  test("finishes the job as failed when the run throws", async () => {
    const api = jobsApi({ claim });
    const events = [];
    await expect(run({ api, events, fail: "The model is unavailable" })).rejects.toThrow(
      "The model is unavailable"
    );
    expect(events.at(-1)).toBe("close");
    expect(api.calls.at(-1)).toMatchObject({
      action: "finish",
      body: { ok: false, error: "The model is unavailable" },
    });
  });

  test("stops before pulling when the job can't be claimed", async () => {
    const api = jobsApi({ claim: [409, { error: "Job j1 is done", code: "not_claimable" }] });
    const events = [];
    await expect(run({ api, events })).rejects.toThrow("claim of job j1 failed: Job j1 is done");
    expect(events).toEqual([]);
  });

  test("fails without finishing when the lease was lost", async () => {
    const api = jobsApi({ claim, heartbeat: [409, { error: "gone", code: "lease_lost" }] });
    const events = [];
    await expect(run({ api, events })).rejects.toThrow("heartbeat of job j1 failed: gone");
    expect(events).toEqual([]);
    expect(api.calls.map(({ action }) => action)).toEqual(["claim", "heartbeat"]);
  });
});
