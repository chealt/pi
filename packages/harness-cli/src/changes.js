import { CURRENT_VERSION, fetchLatestVersion, isNewer } from "./update-banner.js";

const CHANGELOG_URL =
  "https://raw.githubusercontent.com/chealt/pi/main/packages/harness-cli/CHANGELOG.md";
const ENTRY_HEADER = /^#\s+\[@chealt\/harness-cli-v(\d+\.\d+\.\d+)\]/;

/** Parse the release entries of the harness CLI changelog, newest first. */
const parseChangelog = (markdown) => {
  const entries = [];
  let current;
  const save = () => {
    if (current !== undefined) {
      entries.push({ version: current.version, content: current.lines.join("\n").trim() });
    }
  };
  for (const line of String(markdown).split(/\r?\n/)) {
    const match = line.match(ENTRY_HEADER);
    if (match !== null) {
      save();
      current = { version: match[1], lines: [] };
    } else if (current !== undefined) {
      current.lines.push(line);
    }
  }
  save();
  return entries;
};

/** The harness CLI changelog from the repository, or `undefined` when it cannot be fetched. */
const fetchChangelog = async ({ fetchImpl = fetch, timeout = 5000 } = {}) => {
  try {
    const response = await fetchImpl(CHANGELOG_URL, {
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) {
      return undefined;
    }
    const text = await response.text();
    return typeof text === "string" ? text : undefined;
  } catch {
    return undefined;
  }
};

/** The release entries newer than `current`, up to and including `latest`. */
const changesBetween = (entries, current, latest) =>
  entries.filter(({ version }) => isNewer(version, current) && !isNewer(version, latest));

/** A plain TUI rendering of one changelog entry. */
const formatEntry = ({ version, content }) => {
  const lines = content.split(/\r?\n/).map((line) =>
    line
      .replace(/^###\s+(.*)$/, "$1")
      .replace(/^##\s+(.*)$/, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^\*\s+/, "- ")
  );
  return [`v${version}`, ...lines]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

/** The message shown by `/upgrade show-changes`. */
const formatChanges = (entries, { currentVersion, latest }) =>
  `Changes in @chealt/harness-cli from v${currentVersion} to v${latest}:\n\n${entries
    .map(formatEntry)
    .join("\n\n")}`;

/**
 * The `/upgrade show-changes` action: lists the changelog entries the upgrade
 * would install, or says the CLI is already up to date.
 */
const showChanges = async (
  ctx,
  {
    currentVersion = CURRENT_VERSION,
    fetchLatest = () => fetchLatestVersion(),
    fetchLog = () => fetchChangelog(),
  } = {}
) => {
  const latest = await fetchLatest();
  if (latest === undefined) {
    ctx.ui.notify("Could not check the latest version of @chealt/harness-cli on npm", "error");
    return;
  }
  if (!isNewer(latest, currentVersion)) {
    ctx.ui.notify(`Already on the latest @chealt/harness-cli (v${currentVersion})`, "info");
    return;
  }
  const markdown = await fetchLog();
  if (markdown === undefined) {
    ctx.ui.notify("Could not fetch the @chealt/harness-cli changelog", "error");
    return;
  }
  const changes = changesBetween(parseChangelog(markdown), currentVersion, latest);
  if (changes.length === 0) {
    ctx.ui.notify(
      `No changelog entries found for v${currentVersion} → v${latest}; see ${CHANGELOG_URL}`,
      "warning"
    );
    return;
  }
  ctx.ui.notify(formatChanges(changes, { currentVersion, latest }), "info");
};

export {
  CHANGELOG_URL,
  changesBetween,
  fetchChangelog,
  formatChanges,
  formatEntry,
  parseChangelog,
  showChanges,
};
