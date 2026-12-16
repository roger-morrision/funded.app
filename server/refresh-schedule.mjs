// Per-mint refresh timing for background reads: a successful read waits okMs,
// a missing or failed one is retried after retryMs instead of the full interval.
export function createRefreshSchedule({okMs = 30 * 60_000, retryMs = 2 * 60_000, now = Date.now} = {}) {
  const nextAt = new Map();
  return {
    due: mints => mints.filter(mint => now() >= (nextAt.get(mint) || 0)),
    // Mark before reading so a slow read is not queued twice; mark again with the outcome.
    start: mint => nextAt.set(mint, now() + retryMs),
    done: (mint, ok) => nextAt.set(mint, now() + (ok ? okMs : retryMs)),
  };
}
