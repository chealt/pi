const DEFAULT_DEBOUNCE_MS = 1000;
const DEFAULT_MIN_BACKOFF_MS = 1000;
const DEFAULT_MAX_BACKOFF_MS = 5 * 60 * 1000;

/**
 * Continuous sync: subscribe to an `ObservableSessionStore`-like store
 * (`subscribe(listener(sessionId))`) and push each changed session in the
 * background, debounced. It never blocks the store or the agent loop: a
 * commit only marks the session dirty. Retryable failures (network, 5xx,
 * 429) back off exponentially; a conflict or a refused token stops syncing
 * that session and is reported to `onError`.
 */
const startContinuousSync = ({
  client,
  store,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  minBackoffMs = DEFAULT_MIN_BACKOFF_MS,
  maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
  onError = () => {},
  onSynced = () => {},
}) => {
  const dirty = new Set();
  const failed = new Set();
  let timer;
  let running;
  let backoff = 0;
  let stopped = false;

  const schedule = (delay) => {
    if (stopped || timer !== undefined) {
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      running = run().finally(() => {
        running = undefined;
        if (dirty.size > 0) {
          schedule(backoff > 0 ? backoff : debounceMs);
        }
      });
    }, delay);
  };

  const run = async () => {
    const ids = [...dirty];
    dirty.clear();
    let retry = false;
    for (const id of ids) {
      try {
        const entries = store.read(id);
        if (entries === undefined || entries.length === 0) {
          continue;
        }
        const result = await client.push(id, entries);
        onSynced(id, result);
      } catch (error) {
        onError(error, id);
        if (error.retryable) {
          dirty.add(id);
          retry = true;
        } else {
          failed.add(id);
        }
      }
    }
    backoff = retry ? Math.min(maxBackoffMs, Math.max(minBackoffMs, backoff * 2)) : 0;
  };

  const mark = (id) => {
    if (!failed.has(id)) {
      dirty.add(id);
      schedule(debounceMs);
    }
  };

  const unsubscribe = store.subscribe((id) => mark(id));

  /** Push everything pending now, and wait for it. */
  const flush = async () => {
    clearTimeout(timer);
    timer = undefined;
    await running;
    if (dirty.size > 0) {
      await run();
    }
  };

  const stop = async () => {
    unsubscribe();
    await flush();
    stopped = true;
    clearTimeout(timer);
  };

  return { mark, flush, stop };
};

export { startContinuousSync };
