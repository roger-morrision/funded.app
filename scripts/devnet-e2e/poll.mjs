import { FlowScheduledError } from './flow.mjs';

export const DEFAULT_POLL_TIMEOUT_MS = 12 * 60_000; // holder period is 5 minutes plus payout delay and finalization
export const DEFAULT_POLL_INTERVAL_MS = 15_000;
export const MAX_POLL_TIMEOUT_MS = 60 * 60_000;

const bounded = (raw, fallback, min, max) => {
  const n = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`Poll setting ${raw} must be between ${min} and ${max} ms.`);
  return Math.floor(n);
};

// Read-only polling settings. Timeout is capped so a stuck flow cannot hang the run.
export function pollSettings(env = {}) {
  return {
    timeoutMs: bounded(env.FUNDED_E2E_POLL_TIMEOUT_MS, DEFAULT_POLL_TIMEOUT_MS, 0, MAX_POLL_TIMEOUT_MS),
    intervalMs: bounded(env.FUNDED_E2E_POLL_INTERVAL_MS, DEFAULT_POLL_INTERVAL_MS, 1, 5 * 60_000),
  };
}

const realSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// `check()` returns { done: true, value } or { done: false, info } and may throw to abort.
// Only GET requests belong here; polling never spends funds. On timeout it throws
// FlowScheduledError carrying the last observation.
export async function pollUntil(ctx, check, { label }) {
  const { timeoutMs, intervalMs } = pollSettings(ctx.env);
  const sleep = ctx.sleep || realSleep;
  const now = ctx.now || Date.now;
  const deadline = now() + timeoutMs;
  let last = null;
  for (;;) {
    let result;
    // A gateway error while the app restarts (e.g. a concurrent deploy) is not a flow failure:
    // keep polling until the deadline. Every other error still aborts the flow.
    try { result = await check(); }
    catch (error) {
      if (!/HTTP 50[234]\b/.test(String(error?.message))) throw error;
      result = { done: false, info: String(error.message) };
    }
    if (result.done) return result.value;
    last = result.info ?? null;
    if (now() + intervalMs > deadline) break;
    await sleep(intervalMs);
  }
  throw new FlowScheduledError(`${label} did not complete within ${Math.round(timeoutMs / 1000)}s; re-run later.`, null, last);
}
