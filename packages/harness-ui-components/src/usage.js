/**
 * Token use and cost of a session and its parts, from the `usage` pi records
 * on every assistant message: `{ input, output, cacheRead, cacheWrite, cost:
 * { total } }` (cost in USD). A usage here is `{ input, output, cacheRead,
 * cacheWrite, cost }`, every field a number.
 */

const FIELDS = ["input", "output", "cacheRead", "cacheWrite", "cost"];

/** A count or amount that can be added: a positive finite number, else 0. */
const amount = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * The usage of a message (its `usage`), or undefined when it has none or
 * all of it is zero (user and tool result messages, older logs, aborted
 * streams).
 */
const usageOf = (message) => {
  const usage = message?.usage;
  if (usage === null || typeof usage !== "object") {
    return undefined;
  }
  const read = {
    input: amount(usage.input),
    output: amount(usage.output),
    cacheRead: amount(usage.cacheRead),
    cacheWrite: amount(usage.cacheWrite),
    cost: amount(typeof usage.cost === "object" ? usage.cost?.total : usage.cost),
  };
  return FIELDS.some((field) => read[field] > 0) ? read : undefined;
};

/** The sum of two usages; either may be undefined. */
const addUsage = (a, b) => {
  if (a === undefined || b === undefined) {
    return a === undefined ? (b === undefined ? undefined : { ...b }) : { ...a };
  }
  return Object.fromEntries(FIELDS.map((field) => [field, amount(a[field]) + amount(b[field])]));
};

/** The usage of every assistant message in a session's entries, or undefined. */
const sessionUsage = (entries) =>
  (Array.isArray(entries) ? entries : [])
    .filter((entry) => entry?.type === "message" && entry.message?.role === "assistant")
    .reduce((total, entry) => addUsage(total, usageOf(entry.message)), undefined);

/** Every token the model read: new input and cache reads and writes. */
const tokensIn = (usage) =>
  amount(usage?.input) + amount(usage?.cacheRead) + amount(usage?.cacheWrite);

/** A token count, short: "950", "1.2k", "34k", "1.5M". */
const formatTokens = (count) => {
  const value = Math.round(amount(count));
  if (value < 1000) {
    return String(value);
  }
  if (value < 1_000_000) {
    return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;
  }
  return `${(value / 1_000_000).toFixed(1)}M`;
};

/** A cost in USD: "$0.42", "<$0.01", "$0". */
const formatCost = (cost) => {
  const value = amount(cost);
  if (value === 0) {
    return "$0";
  }
  return value < 0.01 ? "<$0.01" : `$${value.toFixed(2)}`;
};

/** A usage on one line: "12k in · 456 out · $0.04". */
const usageLabel = (usage) =>
  `${formatTokens(tokensIn(usage))} in · ${formatTokens(usage?.output)} out · ${formatCost(usage?.cost)}`;

/** A usage in full: "tokens in 12,345 (10,000 cached), tokens out 456, cost $0.0412". */
const usageDescription = (usage) =>
  usageRows(usage)
    .map(({ label, value }) => `${label.toLowerCase()} ${value}`)
    .join(", ");

/**
 * A usage as the rows of the session's usage card: `{ label, value }` for
 * tokens in (with the cached share), tokens out and cost.
 */
const usageRows = (usage) => {
  const number = (value) => Math.round(amount(value)).toLocaleString("en-US");
  const cached = amount(usage?.cacheRead);
  const cost = amount(usage?.cost);
  return [
    {
      label: "Tokens in",
      value: `${number(tokensIn(usage))}${cached > 0 ? ` (${number(cached)} cached)` : ""}`,
    },
    { label: "Tokens out", value: number(usage?.output) },
    { label: "Cost", value: cost === 0 ? "$0" : `$${cost.toFixed(4)}` },
  ];
};

export {
  addUsage,
  formatCost,
  formatTokens,
  sessionUsage,
  tokensIn,
  usageDescription,
  usageLabel,
  usageOf,
  usageRows,
};
