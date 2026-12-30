import { afterEach, describe, expect, test, vi } from "vitest";
import { createHarnessClient, HarnessApiError } from "../src/client.js";

class FakeEventSource extends EventTarget {
  static instances = [];

  constructor(url) {
    super();
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  send(type, data, lastEventId = "") {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data), lastEventId }));
  }

  close() {
    this.closed = true;
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe("harness client", () => {
  test("sends JSON requests with the token", async () => {
    const calls = [];
    const client = createHarnessClient({
      baseUrl: "http://h/",
      token: "t",
      fetch: async (url, init) => {
        calls.push([url, init]);
        return new Response(JSON.stringify({ ok: true }), { status: 202 });
      },
    });
    expect(await client.prompt("a b", "hi")).toEqual({ ok: true });
    const [url, init] = calls[0];
    expect(url).toBe("http://h/sessions/a%20b/prompt");
    expect(init.method).toBe("POST");
    expect(init.headers.authorization).toBe("Bearer t");
    expect(JSON.parse(init.body)).toEqual({ text: "hi" });
  });

  test("lists sessions, asking for a limit when given one", async () => {
    const urls = [];
    const client = createHarnessClient({
      baseUrl: "http://h",
      fetch: async (url) => {
        urls.push(url);
        return new Response("[]");
      },
    });
    await client.listSessions();
    await client.listSessions({ limit: 500 });
    expect(urls).toEqual(["http://h/sessions", "http://h/sessions?limit=500"]);
  });

  test("throws API errors", async () => {
    const client = createHarnessClient({
      baseUrl: "http://h",
      fetch: async () => new Response(JSON.stringify({ error: "busy" }), { status: 409 }),
    });
    const error = await client.resume("a").catch((caught) => caught);
    expect(error).toBeInstanceOf(HarnessApiError);
    expect(error.status).toBe(409);
    expect(error.message).toBe("busy");
  });

  test("reconnects the stream after the last entry", async () => {
    vi.useFakeTimers();
    FakeEventSource.instances = [];
    const client = createHarnessClient({
      baseUrl: "http://h",
      token: "t",
      EventSource: FakeEventSource,
      retryDelay: () => 0,
    });
    const seen = [];
    const subscription = client.subscribe("s", {
      onEntry: (entry, index) => seen.push(["entry", entry.type, index]),
      onStatus: (status) => seen.push(["status", status.running]),
      onConnectionChange: (connected) => seen.push(["connected", connected]),
    });
    const first = FakeEventSource.instances[0];
    expect(first.url).toBe("http://h/sessions/s/events?token=t");
    first.onopen();
    first.send("entry", { type: "message" }, "4");
    first.send("status", { running: true });
    first.onerror();
    expect(first.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    const second = FakeEventSource.instances[1];
    expect(second.url).toBe("http://h/sessions/s/events?lastEventId=4&token=t");
    subscription.close();
    expect(second.closed).toBe(true);
    expect(seen).toEqual([
      ["connected", true],
      ["entry", "message", 4],
      ["status", true],
      ["connected", false],
    ]);
  });

  const sessionsClient = () => {
    FakeEventSource.instances = [];
    return createHarnessClient({
      baseUrl: "http://h",
      token: "t",
      EventSource: FakeEventSource,
      retryDelay: () => 0,
    });
  };

  test("streams session list changes and reconnects", async () => {
    vi.useFakeTimers();
    const seen = [];
    const subscription = sessionsClient().subscribeSessions({
      onSession: (item) => seen.push(["session", item.id]),
      onConnectionChange: (connected) => seen.push(["connected", connected]),
      onUnavailable: () => seen.push(["unavailable"]),
    });
    const first = FakeEventSource.instances[0];
    expect(first.url).toBe("http://h/sessions/events?token=t");
    first.onopen();
    first.send("session", { id: "a" });
    first.readyState = 2;
    first.onerror();
    expect(first.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    const second = FakeEventSource.instances[1];
    expect(second.url).toBe("http://h/sessions/events?token=t");
    second.onopen();
    second.send("session", { id: "b" });
    subscription.close();
    expect(second.closed).toBe(true);
    expect(seen).toEqual([
      ["connected", true],
      ["session", "a"],
      ["connected", false],
      ["connected", true],
      ["session", "b"],
    ]);
  });

  test("retries network errors before the stream opens", async () => {
    vi.useFakeTimers();
    const seen = [];
    sessionsClient().subscribeSessions({ onUnavailable: () => seen.push("unavailable") });
    const first = FakeEventSource.instances[0];
    first.readyState = 0;
    first.onerror();
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(seen).toEqual([]);
  });

  test("reports a refused stream as unavailable and stops", async () => {
    const seen = [];
    sessionsClient().subscribeSessions({
      onUnavailable: () => seen.push("unavailable"),
      onConnectionChange: (connected) => seen.push(connected),
    });
    const first = FakeEventSource.instances[0];
    first.readyState = 2;
    first.onerror();
    expect(first.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(seen).toEqual(["unavailable"]);
  });
});
