import { basename } from "node:path";
import { keyHint, keyText, rawKeyHint } from "@earendil-works/pi-coding-agent";
import { CURRENT_VERSION } from "./update-banner.js";

const APP_NAME = "chealt harness";

/** The header's first line: the harness name and version. */
const headerTitle = (version = CURRENT_VERSION) => `${APP_NAME} v${version}`;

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
 * name and the installed @chealt/harness-cli version.
 */
const createBrandingExtension =
  ({ version = CURRENT_VERSION } = {}) =>
  (pi) => {
    pi.on("session_start", (_event, ctx) => {
      if (!ctx.hasUI) {
        return;
      }
      ctx.ui.setTitle(terminalTitle(ctx.cwd));
      ctx.ui.setHeader((_tui, theme) => ({
        render: () => [
          "",
          `${theme.fg("accent", APP_NAME)} ${theme.fg("dim", `v${version}`)}`,
          hints(theme),
          "",
        ],
        invalidate() {},
      }));
    });
  };

export { APP_NAME, createBrandingExtension, headerTitle, terminalTitle };
