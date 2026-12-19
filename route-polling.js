// Each poll owns a signal; callers must check it before publishing results from
// transports (such as Solana SDK calls) that do not support cancellation.
// Moving between pages keeps data that is still fresh: a route change only loads
// now when this poll has no successful result from the last interval for the
// same key (for example the connected wallet). Explicit refresh() always loads.
export function createRoutePoller({ run, active, intervalMs, key = () => '', document = globalThis.document, window = globalThis.window, maxBackoffMs = intervalMs * 8, now = () => Date.now() }) {
  let timer, controller;
  let running = false, stopped = false, suspended = false, refreshPending = false, failures = 0;
  let runningKey, freshKey, freshAt = -Infinity;
  const eligible = () => !stopped && !suspended && !document.hidden && active();
  const fresh = () => freshKey === key() && now() - freshAt < intervalMs;
  function schedule(delay = intervalMs) {
    clearTimeout(timer);
    if (!stopped && !suspended && !document.hidden) timer = setTimeout(tick, delay);
  }
  async function tick() {
    if (running || stopped || suspended || document.hidden) return;
    if (!active()) { schedule(); return; }
    running = true;
    runningKey = key();
    controller = new AbortController();
    try {
      await run(controller.signal);
      if (!controller.signal.aborted) { failures = 0; freshKey = runningKey; freshAt = now(); }
    }
    catch (error) { if (!controller.signal.aborted && error?.name !== 'AbortError') failures = Math.min(failures + 1, 8); }
    finally {
      running = false;
      const delay = refreshPending ? 0 : Math.min(maxBackoffMs, intervalMs * 2 ** failures);
      refreshPending = false;
      schedule(delay);
    }
  }
  function changed() {
    clearTimeout(timer);
    if (!eligible()) { controller?.abort(); refreshPending = false; schedule(); return; }
    if (running) { if (controller?.signal.aborted) refreshPending = true; return; }
    schedule(0);
  }
  // Leaving a page lets a load in progress finish, so its result is ready on return.
  function routeChanged() {
    if (!eligible()) { if (!running) schedule(); return; }
    if (running) { if (controller?.signal.aborted || runningKey !== key()) refreshPending = true; return; }
    if (fresh()) { schedule(Math.max(0, intervalMs - (now() - freshAt))); return; }
    schedule(0);
  }
  const suspend = () => { suspended = true; clearTimeout(timer); controller?.abort(); };
  const resume = () => { suspended = false; changed(); };
  const reconnected = () => { failures = 0; if (running && eligible()) refreshPending = true; else changed(); };
  const events = [['visibilitychange', changed, document], ['hashchange', routeChanged, window], ['popstate', routeChanged, window], ['funded:route-change', routeChanged, window], ['pagehide', suspend, window], ['pageshow', resume, window], ['online', reconnected, window]];
  for (const [event, handler, target] of events) target.addEventListener(event, handler);
  function stop() {
    stopped = true;
    clearTimeout(timer);
    controller?.abort();
    for (const [event, handler, target] of events) target.removeEventListener(event, handler);
  }
  schedule();
  return { stop, refresh: changed };
}
