import { basename } from "node:path";
import { keyHint, keyText, rawKeyHint } from "@earendil-works/pi-coding-agent";

const APP_NAME = "chealt harness";

/** The header's first line: the harness name (the version is in the footer). */
const headerTitle = () => APP_NAME;

/** The terminal title for a working directory. */
const terminalTitle = (cwd) => `${APP_NAME} - ${basename(cwd)}`;

const hints = (theme) =>
  [
    keyHint("app.interrupt", "interrupt"),
    rawKeyHint(`${keyText("app.clear")}/${keyText("app.exit")}`, "clear/exit"),
    rawKeyHint("/", "commands"),
    rawKeyHint("!", "bash"),
    keyHint("app.tools.expand", "more"),
  ].join(theme.fg("muted", " · "));

/**
 * Replaces pi's startup header and terminal title with the chealt harness
 * name. The installed version is shown in the footer (update-banner.js).
 */
const createBrandingExtension = () => (pi) => {
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI) {
      return;
    }
    ctx.ui.setTitle(terminalTitle(ctx.cwd));
    ctx.ui.setHeader((_tui, theme) => ({
      render: () => ["", theme.fg("accent", headerTitle()), hints(theme), ""],
      invalidate() {},
    }));
  });
};

export { APP_NAME, createBrandingExtension, headerTitle, terminalTitle };
