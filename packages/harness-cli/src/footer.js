import { FooterComponent } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { STATUS } from "./update-banner.js";
import { UPGRADE_STATUS } from "./upgrade.js";

const OWN_LINE = new Set([STATUS, UPGRADE_STATUS]);

/** footerData without the update notice and upgrade indicator, which the footer renders on its own line. */
const withoutUpdateNotice = (footerData) => ({
  getGitBranch: () => footerData.getGitBranch(),
  getAvailableProviderCount: () => footerData.getAvailableProviderCount(),
  onBranchChange: (callback) => footerData.onBranchChange(callback),
  getExtensionStatuses: () =>
    new Map([...footerData.getExtensionStatuses()].filter(([key]) => !OWN_LINE.has(key))),
});

/**
 * A footer component that renders pi's built-in footer (cwd, git branch,
 * token stats, model and the other extension statuses) for the current
 * session, then the update notice (the `harness-version` status) as plain
 * text on its own line. While /upgrade runs, its indicator (the
 * `harness-upgrade` status) replaces the update notice.
 */
const createFooter = ({ getSession, tui, theme, footerData }) => {
  const builtIn = new FooterComponent(getSession(), withoutUpdateNotice(footerData));
  const unsubscribe = footerData.onBranchChange(() => tui.requestRender());
  return {
    invalidate: () => builtIn.invalidate(),
    dispose: () => {
      unsubscribe();
      builtIn.dispose();
    },
    render: (width) => {
      const session = getSession();
      builtIn.setSession(session);
      builtIn.setAutoCompactEnabled(session.autoCompactionEnabled !== false);
      const lines = builtIn.render(width);
      const statuses = footerData.getExtensionStatuses();
      const notice = statuses.get(UPGRADE_STATUS) ?? statuses.get(STATUS);
      return notice === undefined
        ? lines
        : [...lines, truncateToWidth(theme.fg("dim", notice), width, theme.fg("dim", "..."))];
    },
  };
};

/**
 * Replaces pi's footer with `createFooter`. `getSession` returns the
 * runtime's current session (it changes on /new and /resume).
 */
const createFooterExtension =
  ({ getSession }) =>
  (pi) => {
    pi.on("session_start", (_event, ctx) => {
      if (ctx.hasUI === false) {
        return;
      }
      ctx.ui.setFooter((tui, theme, footerData) =>
        createFooter({ getSession, tui, theme, footerData })
      );
    });
  };

export { createFooter, createFooterExtension };
