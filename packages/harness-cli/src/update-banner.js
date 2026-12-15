import { readFileSync } from "node:fs";

const PACKAGE = "@chealt/harness-cli";
/** The footer status key (pi shows extension statuses in its footer). */
const STATUS = "harness-version";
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

/**
 * The footer status: the installed version, plus the newer one and /upgrade
 * when npm has an update (`v1.9.1 → 1.10.0 · /upgrade`).
 */
const footerStatus = (current, latest) =>
  latest !== undefined && isNewer(latest, current)
    ? `v${current} → ${latest} · /upgrade`
    : `v${current}`;

/**
 * Shows the installed harness CLI version in the footer, and the newer
 * version with /upgrade when one is on npm, checked on startup and after each
 * prompt (at most once per `interval`).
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
    let latest;
    const check = async (ctx) => {
      if (lastCheck !== undefined && now() - lastCheck < interval) {
        return;
      }
      lastCheck = now();
      latest = (await fetchLatest()) ?? latest;
      ctx.ui.setStatus(STATUS, footerStatus(currentVersion, latest));
    };
    pi.on("session_start", (_event, ctx) => {
      ctx.ui.setStatus(STATUS, footerStatus(currentVersion, latest));
      void check(ctx);
    });
    pi.on("agent_end", (_event, ctx) => void check(ctx));
  };

export {
  CHECK_INTERVAL,
  CURRENT_VERSION,
  STATUS,
  createUpdateBannerExtension,
  fetchLatestVersion,
  footerStatus,
  isNewer,
};
