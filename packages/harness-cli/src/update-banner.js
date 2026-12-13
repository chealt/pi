import { readFileSync } from "node:fs";

const PACKAGE = "@chealt/harness-cli";
const WIDGET = "harness-update";
/** The minimum time between npm checks after each prompt. */
const CHECK_INTERVAL = 60 * 60 * 1000;

/** The installed harness CLI version, from its package.json. */
const CURRENT_VERSION = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
).version;

const parse = (version) =>
  String(version)
    .replace(/^v/, "")
    .split("-")[0]
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);

/** Whether `latest` is a newer release than `current` (ignoring prerelease tags). */
const isNewer = (latest, current) => {
  const a = parse(latest);
  const b = parse(current);
  for (let index = 0; index < 3; index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) {
      return (a[index] ?? 0) > (b[index] ?? 0);
    }
  }
  return false;
};

/** The latest published version on npm, or `undefined` when it cannot be fetched. */
const fetchLatestVersion = async ({ fetchImpl = fetch, timeout = 5000 } = {}) => {
  try {
    const response = await fetchImpl(`https://registry.npmjs.org/${PACKAGE}/latest`, {
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) {
      return undefined;
    }
    const { version } = await response.json();
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
};

/** The banner lines, or `undefined` when no update exists. */
const bannerLines = (current, latest) =>
  latest !== undefined && isNewer(latest, current)
    ? [`Update available: ${PACKAGE} ${current} → ${latest}. Run /upgrade to install it.`]
    : undefined;

/**
 * Shows a small banner above the editor when a newer harness CLI is on npm,
 * checked on startup and after each prompt (at most once per `interval`);
 * hidden when up to date.
 */
const createUpdateBannerExtension =
  ({
    currentVersion = CURRENT_VERSION,
    fetchLatest = () => fetchLatestVersion(),
    interval = CHECK_INTERVAL,
    now = Date.now,
  } = {}) =>
  (pi) => {
    let lastCheck;
    const check = async (ctx) => {
      if (lastCheck !== undefined && now() - lastCheck < interval) {
        return;
      }
      lastCheck = now();
      const latest = await fetchLatest();
      if (latest === undefined) {
        return;
      }
      ctx.ui.setWidget(WIDGET, bannerLines(currentVersion, latest));
    };
    pi.on("session_start", (_event, ctx) => void check(ctx));
    pi.on("agent_end", (_event, ctx) => void check(ctx));
  };

export {
  CHECK_INTERVAL,
  CURRENT_VERSION,
  WIDGET,
  bannerLines,
  createUpdateBannerExtension,
  fetchLatestVersion,
  isNewer,
};
