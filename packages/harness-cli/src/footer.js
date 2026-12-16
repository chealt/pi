import { FooterComponent } from "@earendil-works/pi-coding-agent";
import { Container, MouseRegion, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { AUTH_STATUS_KEY, STATUS_KEY as SYNC_STATUS } from "./sync.js";
import { STATUS } from "./update-banner.js";
import { UPGRADE_STATUS } from "./upgrade.js";

const OWN_LINE = new Set([STATUS, UPGRADE_STATUS, SYNC_STATUS, AUTH_STATUS_KEY]);

/** footerData without the statuses the footer renders on its own line: the update notice, the upgrade indicator and sync. */
const withoutUpdateNotice = (footerData) => ({
  getGitBranch: () => footerData.getGitBranch(),
  getAvailableProviderCount: () => footerData.getAvailableProviderCount(),
  onBranchChange: (callback) => footerData.onBranchChange(callback),
  getExtensionStatuses: () =>
    new Map([...footerData.getExtensionStatuses()].filter(([key]) => !OWN_LINE.has(key))),
});

/** Whether the update notice offers a newer version (`v1.9.1 → 1.10.0 · /upgrade`). */
const offersUpgrade = (notice) => notice?.endsWith("/upgrade") === true;

/**
 * A footer component that renders pi's built-in footer (cwd, git branch,
 * token stats, model and the other extension statuses) for the current
 * session, then the update notice (the `harness-version` status) as plain
 * text on its own line. While /upgrade runs, its indicator (the
 * `harness-upgrade` status) replaces the update notice. The sync and
 * sign-in status icons sit at the right end of that line, so they never
 * push other statuses around.
 *
 * In fullscreen mode, clicking the notice line while it offers a newer
 * version runs `upgrade` (the shared action from upgrade.js). Clicks do
 * nothing while the upgrade indicator is shown, so an upgrade runs once.
 */
const createFooter = ({ getSession, tui, theme, footerData, upgrade }) => {
  const builtIn = new FooterComponent(getSession(), withoutUpdateNotice(footerData));
  const unsubscribe = footerData.onBranchChange(() => tui.requestRender());
  const statusLine = {
    render: (width) => {
      const session = getSession();
      builtIn.setSession(session);
      builtIn.setAutoCompactEnabled(session.autoCompactionEnabled !== false);
      return builtIn.render(width);
    },
    invalidate: () => builtIn.invalidate(),
  };
  const noticeLine = {
    render: (width) => {
      const statuses = footerData.getExtensionStatuses();
      const notice = statuses.get(UPGRADE_STATUS) ?? statuses.get(STATUS);
      const right = [statuses.get(SYNC_STATUS), statuses.get(AUTH_STATUS_KEY)]
        .filter((text) => text !== undefined)
        .join(" ");
      if (notice === undefined && right === "") {
        return [];
      }
      const rightWidth = visibleWidth(right);
      const room = Math.max(0, width - rightWidth - (right === "" ? 0 : 1));
      const left =
        notice === undefined
          ? ""
          : truncateToWidth(theme.fg("dim", notice), room, theme.fg("dim", "..."));
      if (right === "") {
        return [left];
      }
      if (rightWidth >= width) {
        return [truncateToWidth(right, width)];
      }
      return [left + " ".repeat(width - visibleWidth(left) - rightWidth) + right];
    },
    invalidate: () => {},
  };
  const onNoticeMouse = (event) => {
    const statuses = footerData.getExtensionStatuses();
    if (
      upgrade === undefined ||
      event.type !== "click" ||
      event.button !== "left" ||
      statuses.has(UPGRADE_STATUS) ||
      !offersUpgrade(statuses.get(STATUS))
    ) {
      return undefined;
    }
    void upgrade();
    return { handled: true };
  };
  const container = new Container();
  container.addChild(statusLine);
  container.addChild(new MouseRegion(noticeLine, onNoticeMouse));
  return {
    invalidate: () => container.invalidate(),
    dispose: () => {
      unsubscribe();
      builtIn.dispose();
    },
    render: (width) => container.render(width),
    handleMouse: (event) => container.handleMouse(event),
  };
};

/**
 * Replaces pi's footer with `createFooter`. `getSession` returns the
 * runtime's current session (it changes on /new and /resume); `upgrade`
 * is the shared upgrade action, run with the session's context when the
 * update notice is clicked.
 */
const createFooterExtension =
  ({ getSession, upgrade }) =>
  (pi) => {
    pi.on("session_start", (_event, ctx) => {
      if (ctx.hasUI === false) {
        return;
      }
      ctx.ui.setFooter((tui, theme, footerData) =>
        createFooter({
          getSession,
          tui,
          theme,
          footerData,
          upgrade: upgrade === undefined ? undefined : () => upgrade(ctx),
        })
      );
    });
  };

export { createFooter, createFooterExtension };
