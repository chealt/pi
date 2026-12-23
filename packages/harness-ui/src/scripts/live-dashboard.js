/**
 * Keeps the home page dashboard current without a reload. It re-renders the
 * dashboard on the server (`/partials/dashboard`, so the issue trackers'
 * tokens stay there) and swaps it in:
 *
 * - when a session changes (the API's session change stream,
 *   `client.subscribeSessions`, as live-sessions.js): sessions starting,
 *   finishing or waiting for the user move items between buckets and
 *   Needs attention. Changes in quick succession refresh once, after
 *   `SESSION_DELAY_MS`;
 * - every `INTERVAL_MS` while the page is visible, for what changes outside
 *   the harness (checks, reviews, CI, issues);
 * - as soon as the page becomes visible again.
 */
import { createHarnessClient } from "@chealt/harness-ui-components/client";

const INTERVAL_MS = 60_000;
const SESSION_DELAY_MS = 2_000;

/**
 * Refresh `container` (whose `data-live-dashboard` is the partial's URL) on
 * session changes, every `interval` ms while `doc` is visible and when it
 * shows again. Returns `{ refresh, stop }`.
 */
const followDashboard = ({
  container,
  client,
  doc = document,
  fetchImpl = (...args) => fetch(...args),
  interval = INTERVAL_MS,
  sessionDelay = SESSION_DELAY_MS,
}) => {
  const url = container.dataset.liveDashboard;
  let timer;
  let pending;
  let inFlight = false;
  let again = false;
  const refresh = async () => {
    if (inFlight) {
      again = true;
      return;
    }
    inFlight = true;
    again = false;
    try {
      const response = await fetchImpl(url, { headers: { accept: "text/html" } });
      // A redirect to sign in, or an error page: keep what is shown.
      if (response.ok && !response.redirected) {
        container.innerHTML = await response.text();
      }
    } catch {
      // Offline: the next refresh tries again.
    } finally {
      inFlight = false;
    }
    if (again) {
      await refresh();
    }
  };
  const onSession = () => {
    if (pending === undefined) {
      pending = setTimeout(() => {
        pending = undefined;
        refresh();
      }, sessionDelay);
    }
  };
  const schedule = () => {
    const visible = doc.visibilityState !== "hidden";
    if (visible && timer === undefined) {
      timer = setInterval(refresh, interval);
    } else if (!visible) {
      clearInterval(timer);
      timer = undefined;
    }
  };
  const onVisibility = () => {
    schedule();
    if (doc.visibilityState !== "hidden") {
      refresh();
    }
  };
  doc.addEventListener("visibilitychange", onVisibility);
  let connectedBefore = false;
  let missed = false;
  const subscription = client?.subscribeSessions?.({
    onSession,
    // On a reconnect, catch up on changes missed while disconnected. The
    // first connection has nothing to catch up on: the page is fresh. A
    // failed first connection does, because the page may have been open for
    // a while before the stream opened.
    onConnectionChange: (connected) => {
      if (connected) {
        if (connectedBefore || missed) {
          onSession();
        }
        connectedBefore = true;
        missed = false;
      } else {
        missed = true;
      }
    },
    onUnavailable: () => {},
  });
  schedule();
  return {
    refresh,
    stop: () => {
      subscription?.close();
      clearInterval(timer);
      clearTimeout(pending);
      doc.removeEventListener("visibilitychange", onVisibility);
    },
  };
};

if (typeof document !== "undefined") {
  const container = document.querySelector("[data-live-dashboard]");
  if (container !== null) {
    followDashboard({
      container,
      client: createHarnessClient({ baseUrl: new URL("/api", location.href).href }),
    });
  }
}

export { followDashboard };
