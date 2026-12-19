/**
 * Keeps the sidebar's session list current without a reload: sessions
 * started elsewhere (the TUI, a PR review in CI) appear, and the others'
 * status follows. It asks the API for the sessions every `INTERVAL_MS`
 * while the page is visible, and as soon as it becomes visible again.
 */
import { createHarnessClient } from "@chealt/harness-ui-components/client";
import { listItems } from "../lib/sessions.js";

const INTERVAL_MS = 10_000;

/**
 * Refresh `lists` (`<pi-session-list>` elements) from `client.listSessions`
 * every `interval` ms while `doc` is visible. Returns `stop()`.
 */
const followSessions = ({ lists, client, doc = document, interval = INTERVAL_MS }) => {
  let timer;
  let inFlight = false;
  const refresh = async () => {
    if (inFlight) {
      return;
    }
    inFlight = true;
    try {
      const items = listItems(await client.listSessions());
      for (const list of lists) {
        list.sync(items);
      }
    } catch {
      // Offline or signed out: the next refresh tries again.
    } finally {
      inFlight = false;
    }
  };
  const schedule = () => {
    clearInterval(timer);
    timer = undefined;
    if (doc.visibilityState !== "hidden") {
      timer = setInterval(refresh, interval);
    }
  };
  const onVisibility = () => {
    schedule();
    if (doc.visibilityState !== "hidden") {
      refresh();
    }
  };
  doc.addEventListener("visibilitychange", onVisibility);
  schedule();
  return {
    refresh,
    stop: () => {
      clearInterval(timer);
      doc.removeEventListener("visibilitychange", onVisibility);
    },
  };
};

if (typeof document !== "undefined") {
  const lists = [...document.querySelectorAll("pi-session-list")];
  if (lists.length > 0) {
    followSessions({
      lists,
      client: createHarnessClient({ baseUrl: new URL("/api", location.href).href }),
    });
  }
}

export { followSessions };
