import { describe, expect, test } from "bun:test";
import { describeRepositories, runDaemon } from "../src/daemon.js";

/** A presence API answering `answers` in turn (a body, or a status and body), recording the reports. */
const presenceApi = (answers) => {
  const reports = [];
  const fetch = async (url, init) => {
    reports.push({ url, auth: init.headers.authorization, ...JSON.parse(init.body) });
    const answer = answers.shift() ?? { heartbeatSeconds: 15, jobs: [] };
    const [status, body] = Array.isArray(answer) ? answer : [200, answer];
    return new Response(JSON.stringify(body), { status });
  };
  return { reports, fetch };
};

/** Stops the daemon after `beats` sleeps, recording how long each was. */
const beats = (count) => {
  const controller = new AbortController();
  const sleeps = [];
  const sleep = async (ms) => {
    sleeps.push(ms);
    if (sleeps.length >= count) {
      controller.abort();
    }
  };
  return { signal: controller.signal, sleep, sleeps };
};

const daemon = (api, clock, options = {}) =>
  runDaemon({
    url: "https://cloud.test/",
    token: "chs_laptop",
    host: "mac",
    repositories: [{ path: "/work/pi", remote: "git@github.com:chealt/pi.git" }],
    runJob: async () => {},
    fetch: api.fetch,
    signal: clock.signal,
    sleep: clock.sleep,
    ...options,
  });

describe("runDaemon", () => {
  test("heartbeats its presence at the server's pace, then reports it stopped", async () => {
    const api = presenceApi([{ heartbeatSeconds: 10, jobs: [] }]);
    const clock = beats(3);
    await daemon(api, clock);
    expect(api.reports.map((report) => report.state)).toEqual([
      "online",
      "online",
      "online",
      "stopped",
    ]);
    expect(api.reports[0]).toMatchObject({
      url: "https://cloud.test/v1/presence",
      auth: "Bearer chs_laptop",
      host: "mac",
      repositories: [{ path: "/work/pi", remote: "git@github.com:chealt/pi.git" }],
    });
    expect(clock.sleeps).toEqual([10_000, 15_000, 15_000]);
  });

  test("stops without sleeping when the signal aborts during a report", async () => {
    const controller = new AbortController();
    const reports = [];
    let sleeps = 0;
    const fetch = async (_url, init) => {
      const report = JSON.parse(init.body);
      reports.push(report.state);
      if (report.state === "online") {
        controller.abort();
      }
      return new Response(JSON.stringify({ heartbeatSeconds: 15, jobs: [] }), { status: 200 });
    };
    await runDaemon({
      url: "https://cloud.test",
      token: "chs_laptop",
      host: "mac",
      repositories: [],
      runJob: async () => {},
      fetch,
      signal: controller.signal,
      sleep: async () => {
        sleeps += 1;
      },
    });
    expect(reports).toEqual(["online", "stopped"]);
    expect(sleeps).toBe(0);
  });

  test("keeps beating through failed reports", async () => {
    const lines = [];
    const api = presenceApi([[503, { error: "down" }]]);
    await daemon(api, beats(2), { log: (line) => lines.push(line) });
    expect(api.reports.map((report) => report.state)).toEqual(["online", "online", "stopped"]);
    expect(lines[0]).toBe("Presence failed: down");
  });

  test("runs each queued job once, in its repository, and skips jobs it has no clone for", async () => {
    const job = { id: "j1", sessionId: "s1", state: "queued", cwd: "/work/pi" };
    const api = presenceApi([
      { jobs: [job, { id: "j2", sessionId: "s2", state: "queued" }] },
      { jobs: [job] },
    ]);
    const ran = [];
    const lines = [];
    await daemon(api, beats(2), {
      runJob: (given) => {
        ran.push(given);
        return new Promise((done) => setTimeout(done, 0));
      },
      log: (line) => lines.push(line),
    });
    expect(ran).toEqual([job]);
    expect(lines).toContain("job j2: the session's repository is not on this device");
    expect(lines).toContain("job j1 ended");
  });
});

describe("describeRepositories", () => {
  test("offers each directory with its origin remote, when it has one", async () => {
    const read = async (path) =>
      path === "/work/pi" ? { remote: "git@github.com:chealt/pi.git" } : undefined;
    expect(await describeRepositories(["/work/pi", "/work/notes"], { read })).toEqual([
      { path: "/work/pi", remote: "git@github.com:chealt/pi.git" },
      { path: "/work/notes" },
    ]);
  });
});
