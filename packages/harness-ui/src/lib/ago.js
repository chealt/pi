import { shortAge } from "@chealt/harness-ui-components";

/**
 * How long ago `date` (ms or an ISO date) was, in a sentence: "3h ago",
 * "just now", or "never" without one.
 */
const ago = (date, now = Date.now()) => {
  const time = typeof date === "number" ? date : Date.parse(date ?? "");
  if (Number.isNaN(time)) {
    return "never";
  }
  const age = shortAge(new Date(time).toISOString(), now);
  return age === "now" ? "just now" : `${age} ago`;
};

export { ago };
