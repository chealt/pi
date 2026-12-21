import { randomBytes } from "node:crypto";
import {
  createAgentEventStreamer,
  forgetSyncCredentials,
  syncServerUrl,
  syncUiUrl,
} from "@chealt/harness-sync";
import { loginToSync } from "@chealt/harness-sync/login";
import { resolveEncryptedSyncClient } from "@chealt/harness-sync/signal";
import { hyperlink } from "@earendil-works/pi-tui";

const STATUS_KEY = "harness-sync";
const AUTH_STATUS_KEY = "harness-auth";
const LOGIN_WIDGET = "harness-sync-login";
const SUBCOMMANDS = ["on", "off", "login", "logout", "ui"];
/** The custom entry linking a replaced session to the next one (`linkSuccessor`). */
const NEXT_SESSION = "harness-next-session";
/** `session_shutdown` reasons where another session takes over in the same process. */
const REPLACING = new Set(["new", "resume", "fork", "reload"]);

const describeError = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Sync for one harness: pushes the session to the sync server during every
 * turn (before each model request), after every run and on shutdown while it
 * is on, as a pi extension, so print mode and pi's TUI share it. Failures are
 * reported, never thrown: local durability never depends on the network.
 *
 * During a run it also streams the agent's events (the reply as it's
 * written, tool calls and results) to the session's open streams in the
 * web UI, through the client of the last successful push (so encrypted when
 * sync is), batched and dropped rather than queued when the server is slow.
 *
 * `client` is a fixed sync client, or `undefined` to resolve the configured
 * one before every push, so signing in or out takes effect at once.
 *
 * In the TUI, the extension shows whether this machine is signed in and the
 * sync state in the status bar (with a link
 * to the session in the web UI once synced) and adds `/sync`:
 * `/sync on|off`, `/sync login|logout` and `/sync ui`.
 *
 * While the TUI is not talking to the cloud (sync off or not signed in), it
 * runs the web UI locally with `startLocalUi` (`() => { url, close }`) and
 * links the session there; it stops the local UI once sync is on and signed
 * in, and when the TUI quits (not when another session replaces this one).
 */
const createHarnessSync = ({
  agentDir,
  store,
  client,
  enabled,
  logger,
  env = process.env,
  startLocalUi,
}) => {
  let on = enabled;
  let phase = "idle";
  let lastError;
  let sessionId;
  let ui;
  // The client of the last successful push: live events go through it,
  // without resolving one (and its Signal device) for every batch.
  let streamClient;
  const streamer = createAgentEventStreamer({
    send: (events) =>
      streamClient === undefined || sessionId === undefined
        ? undefined
        : streamClient.pushAgentEvents?.(sessionId, events),
    // Transient: the next push sends the entries anyway.
    onError: () => {},
  });
  /** The local web UI: `undefined`, `{ pending }`, `{ url, close }` or `{ error }`. */
  let local;
  // The session a new, resumed or forked one replaced in this TUI, until
  // the next `session_start` links it to its successor.
  let replaced;

  const currentClient = () => client ?? resolveEncryptedSyncClient({ agentDir, env });
  const serverUrl = () => (client === undefined ? syncServerUrl({ agentDir, env }) : undefined);
  const sessionUrl = () => {
    const base = syncUiUrl(serverUrl(), env);
    return base === undefined || sessionId === undefined
      ? undefined
      : `${base.replace(/\/+$/, "")}/sessions/${encodeURIComponent(sessionId)}`;
  };

  const localSessionUrl = () =>
    local?.url === undefined || sessionId === undefined
      ? undefined
      : new URL(`sessions/${encodeURIComponent(sessionId)}`, local.url).toString();

  const state = () => ({
    enabled: on,
    url: serverUrl(),
    signedIn: currentClient() !== undefined,
    phase,
    error: lastError,
    sessionUrl: sessionUrl(),
    localUrl: localSessionUrl(),
  });

  const cloudActive = () => on && currentClient() !== undefined;

  const stopLocal = async () => {
    const running = local;
    local = undefined;
    const started = await running?.pending;
    await (started ?? running)?.close?.();
  };

  /** Start the local UI when the TUI is not talking to the cloud; stop it when it is. */
  const syncLocal = () => {
    if (ui === undefined || startLocalUi === undefined) {
      return;
    }
    if (cloudActive()) {
      if (local !== undefined) {
        stopLocal().catch((error) => logger?.log?.(`local UI: ${describeError(error)}`));
      }
      return;
    }
    if (local !== undefined) {
      return;
    }
    const pending = Promise.resolve()
      .then(() => startLocalUi())
      .then(
        (started) => {
          if (local?.pending !== pending) {
            started.close();
            return undefined;
          }
          local = started;
          render();
          return started;
        },
        (error) => {
          if (local?.pending === pending) {
            local = { error: describeError(error) };
            render();
          }
          return undefined;
        }
      );
    local = { pending };
  };

  /** A link for the status bar, before the status icon. */
  const linkText = (theme, label, url) =>
    url === undefined
      ? ""
      : `${hyperlink(theme.fg("accent", label), url)} ${theme.fg("dim", "·")} `;

  /** The local UI link for the status bar, while it runs. */
  const localText = (theme) => linkText(theme, "UI (local)", localSessionUrl());

  /**
   * One line for the status bar, in the active pi theme: the UI link, if
   * any, then one icon for the sync status, so the footer does not shift
   * as the status changes. /sync describes the status in words.
   */
  const statusText = (theme) => {
    const current = state();
    if (!current.enabled) {
      return localText(theme) + theme.fg("dim", "⊘");
    }
    if (!current.signedIn) {
      return localText(theme) + theme.fg("warning", "!");
    }
    const icon =
      phase === "syncing"
        ? theme.fg("muted", "↻")
        : phase === "failed"
          ? theme.fg("error", "✗")
          : theme.fg(phase === "synced" ? "success" : "muted", "✓");
    return linkText(theme, "UI", current.sessionUrl) + icon;
  };

  /** Whether this machine is signed in to sync, shown whether or not sync is on. */
  const authText = (theme) => (state().signedIn ? theme.fg("success", "●") : theme.fg("dim", "○"));

  const render = () => {
    syncLocal();
    ui?.setStatus(AUTH_STATUS_KEY, authText(ui.theme));
    ui?.setStatus(STATUS_KEY, statusText(ui.theme));
  };

  /** Without a TUI, report to the logger; in the TUI the status bar shows it. */
  const report = (line) => {
    if (ui === undefined) {
      (logger?.log ?? console.error)(line);
    }
  };

  /** `ended`: the session is shutting down, so the server marks it idle. */
  const push = async ({ ended = false } = {}) => {
    if (!on || sessionId === undefined) {
      return;
    }
    const active = currentClient();
    if (active === undefined) {
      render();
      return;
    }
    phase = "syncing";
    render();
    try {
      const [result] = await active.pushStore(store, [sessionId], { ended });
      if (result?.error !== undefined) {
        throw result.error;
      }
      phase = "synced";
      lastError = undefined;
      streamClient = active;
      if (result !== undefined && result.pushed > 0) {
        logger?.log?.(`synced ${result.pushed} entries (${result.sequence} in total)`);
      }
    } catch (error) {
      streamClient = undefined;
      phase = "failed";
      lastError = describeError(error);
      report(`sync failed: ${lastError}`);
    }
    render();
  };

  // One push at a time: a push asked for while one runs follows it, once,
  // however many were asked for, so pushes never race each other.
  let pushing;
  let again = false;
  const queuePush = () => {
    if (pushing !== undefined) {
      again = true;
      return pushing;
    }
    pushing = (async () => {
      do {
        again = false;
        await push();
      } while (again);
    })()
      .catch((error) => {
        phase = "failed";
        lastError = describeError(error);
        report(`sync failed: ${lastError}`);
        render();
      })
      .finally(() => {
        pushing = undefined;
      });
    return pushing;
  };

  const setEnabled = async (enabled) => {
    on = enabled;
    if (!on) {
      streamClient = undefined;
      streamer.clear();
    }
    phase = "idle";
    render();
    // Turning sync on catches the server up on what it missed.
    await push();
  };

  /**
   * Point the replaced session's open web UI tabs, local or cloud, at the
   * session that replaced it: a `next-session` entry, which the session page
   * follows (harness-ui-components' connectSession). The model never sees
   * custom entries.
   */
  const linkSuccessor = async (previous, next) => {
    try {
      const entries = store.read(previous);
      if (entries === undefined || entries.length === 0) {
        return;
      }
      store.append(previous, {
        type: "custom",
        customType: NEXT_SESSION,
        data: { sessionId: next },
        id: randomBytes(4).toString("hex"),
        parentId: entries.at(-1)?.id ?? null,
        timestamp: new Date().toISOString(),
      });
      const active = on ? currentClient() : undefined;
      if (active !== undefined) {
        // Push the new session before the link, so a cloud tab that follows
        // it right away finds the session there.
        const [nextResult] = await active.pushStore(store, [next]);
        if (nextResult?.error !== undefined) {
          throw nextResult.error;
        }
        const [result] = await active.pushStore(store, [previous], { ended: true });
        if (result?.error !== undefined) {
          throw result.error;
        }
      }
    } catch (error) {
      logger?.log?.(`linking ${previous} to ${next}: ${describeError(error)}`);
    }
  };

  /** A sentence describing the state, for `/sync` and the CLI. */
  const describe = () => {
    const current = state();
    const where = current.url === undefined ? "" : ` to ${current.url}`;
    if (!current.enabled) {
      return "Sync is off; /sync on turns it on.";
    }
    if (!current.signedIn) {
      return `Sync is on, but this machine is not signed in${where}: /sync login, or /sync off.`;
    }
    const failure = current.error === undefined ? "" : ` The last push failed: ${current.error}`;
    const link = current.sessionUrl === undefined ? "" : ` Open it at ${current.sessionUrl}`;
    return `Sync is on${where}.${failure}${link}`;
  };

  const login = async (ctx) => {
    const { path } = await loginToSync({
      agentDir,
      env,
      onCode: ({ userCode, verificationUriComplete }) => {
        ctx.ui.setWidget(LOGIN_WIDGET, [
          ctx.ui.theme.fg("accent", "Sign in to sync"),
          `Open ${hyperlink(verificationUriComplete, verificationUriComplete)}`,
          `in a browser, sign in with your passkey and approve the code ${ctx.ui.theme.bold(userCode)}`,
        ]);
      },
    }).finally(() => ctx.ui.setWidget(LOGIN_WIDGET, undefined));
    ctx.ui.notify(`Signed in; the token is in ${path}`, "info");
    render();
    await push();
  };

  const command = async (args, ctx) => {
    const [subcommand] = String(args ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (subcommand === "on" || subcommand === "off") {
      await setEnabled(subcommand === "on");
      ctx.ui.notify(describe(), "info");
    } else if (subcommand === "login") {
      await login(ctx);
    } else if (subcommand === "logout") {
      ctx.ui.notify(`Removed ${forgetSyncCredentials(agentDir)}`, "info");
      streamClient = undefined;
      streamer.clear();
      phase = "idle";
      render();
    } else if (subcommand === "ui") {
      await local?.pending;
      const url = cloudActive() ? sessionUrl() : localSessionUrl();
      const why =
        local?.error === undefined
          ? "There is no web UI for this session."
          : `The local UI did not start: ${local.error}`;
      ctx.ui.notify(
        url === undefined ? why : hyperlink(url, url),
        url === undefined ? "warning" : "info"
      );
    } else if (subcommand === undefined) {
      ctx.ui.notify(describe(), phase === "failed" ? "warning" : "info");
    } else {
      ctx.ui.notify(`Unknown /sync ${subcommand}; use one of ${SUBCOMMANDS.join(", ")}`, "error");
    }
  };

  const extension = {
    name: "harness-sync",
    factory: (pi) => {
      pi.on("session_start", async (_event, ctx) => {
        sessionId = ctx.sessionManager.getSessionId();
        ui = ctx.hasUI ? ctx.ui : undefined;
        render();
        const previous = replaced;
        replaced = undefined;
        if (previous !== undefined && previous !== sessionId) {
          await linkSuccessor(previous, sessionId);
        }
      });
      // During a run too, not only after it: until a push, the server has
      // the last run's final reply and shows the session as finished. A
      // turn's start comes before its first prompt is stored, so push before
      // each model request instead: the prompt or the last turn's tool
      // results are stored by then. Push when a reply starts too, for
      // providers without request hooks (such as the faux test provider).
      // Not awaited, so the model request doesn't wait on the network.
      pi.on("before_provider_request", () => {
        void queuePush();
      });
      // A reply starting pushes too; then, like the other events the web
      // UI renders, it streams to the session's open streams.
      pi.on("message_start", (event) => {
        if (event.message?.role === "assistant") {
          void queuePush();
        }
        if (on && streamClient !== undefined) {
          streamer.add(event);
        }
      });
      for (const type of ["message_update", "message_end", "tool_execution_end"]) {
        pi.on(type, (event) => {
          if (on && streamClient !== undefined) {
            streamer.add(event);
          }
        });
      }
      pi.on("agent_end", async (event) => {
        if (on && streamClient !== undefined) {
          streamer.add(event);
          await streamer.flush();
        }
        await queuePush();
      });
      pi.on("session_shutdown", async (event) => {
        streamer.clear();
        await pushing;
        await push({ ended: true });
        ui = undefined;
        if (REPLACING.has(event?.reason)) {
          replaced = sessionId;
        }
        // A new, resumed or forked session (or a reload) replaces this one in
        // the same TUI: keep the local UI running, so the open browser tab
        // keeps working and shows the next session too. Stop it on quit.
        if (!REPLACING.has(event?.reason)) {
          await stopLocal();
        }
      });
      pi.registerCommand("sync", {
        description: "Cloud sync: show it, or /sync on|off|login|logout|ui",
        getArgumentCompletions: (prefix) => {
          const items = SUBCOMMANDS.filter((name) => name.startsWith(prefix)).map((name) => ({
            value: name,
            label: name,
          }));
          return items.length > 0 ? items : null;
        },
        handler: command,
      });
    },
  };

  /**
   * Push other sessions that changed locally, e.g. the ones the artifacts
   * backfill read (`backfill-artifacts.js`), so their metadata gets what
   * this version records, such as `toolCalls` (#403), but only those
   * the server already has: a session that was never synced stays local.
   * `skip` is the session this harness pushes itself, which a second push
   * at the same time would race. `ended` marks them idle, as for a session
   * this harness no longer runs. In the background: failures are logged,
   * never thrown. Resolves to the ids it pushed.
   */
  const pushExisting = async (ids, { skip, ended = false } = {}) => {
    const pushed = [];
    const active = on ? currentClient() : undefined;
    if (active === undefined) {
      return pushed;
    }
    for (const id of ids) {
      if (id === skip || id === sessionId) {
        continue;
      }
      try {
        if ((await active.status(id)) === undefined) {
          continue;
        }
        const entries = store.read(id);
        if (entries !== undefined && entries.length > 0) {
          await active.push(id, entries, { ended });
          pushed.push(id);
        }
      } catch (error) {
        logger?.log?.(`sync of session ${id} failed: ${describeError(error)}`);
      }
    }
    if (pushed.length > 0) {
      logger?.log?.(`synced ${pushed.length} existing sessions`);
    }
    return pushed;
  };

  return {
    extension,
    push,
    pushExisting,
    setEnabled,
    state,
    describe,
    /** The session to push, when no `session_start` names it (print mode before binding). */
    attach: (id) => {
      sessionId ??= id;
    },
  };
};

export { AUTH_STATUS_KEY, STATUS_KEY, createHarnessSync };
