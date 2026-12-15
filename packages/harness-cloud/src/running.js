/**
 * How long an `active` session may go without a push before it no longer
 * counts as running: a harness that was killed, or that stopped mid-turn
 * before it could send its final status, never pushes again.
 */
const STALE_AFTER_MS = 30 * 60 * 1000;

/**
 * Whether a session is running: `active`, and pushed too recently. Without
 * a push time (a log from before it was recorded) it is not.
 */
const isRunning = (metadata, pushedAt, now = Date.now()) =>
  metadata?.status === "active" && typeof pushedAt === "number" && now - pushedAt < STALE_AFTER_MS;

export { STALE_AFTER_MS, isRunning };
