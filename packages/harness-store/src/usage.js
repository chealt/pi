/**
 * A session's token use and cost, summed over the `usage` pi records on
 * every assistant message: `{ input, output, cacheRead, cacheWrite, cost }`,
 * with `cost` the sum of `usage.cost.total` (USD).
 */

const FIELDS = ["input", "output", "cacheRead", "cacheWrite", "cost"];

/** A count or amount that can be added: a positive finite number, else 0. */
const amount = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * The usage of every assistant message in `entries`, or undefined when none
 * has any (older logs, sessions without a reply).
 */
const usageFromEntries = (entries) => {
  const total = Object.fromEntries(FIELDS.map((field) => [field, 0]));
  for (const entry of Array.isArray(entries) ? entries : []) {
    const message = entry?.type === "message" ? entry.message : undefined;
    const usage = message?.role === "assistant" ? message.usage : undefined;
    if (usage === null || typeof usage !== "object") {
      continue;
    }
    total.input += amount(usage.input);
    total.output += amount(usage.output);
    total.cacheRead += amount(usage.cacheRead);
    total.cacheWrite += amount(usage.cacheWrite);
    total.cost += amount(usage.cost?.total);
  }
  return FIELDS.some((field) => total[field] > 0) ? total : undefined;
};

export { usageFromEntries };
