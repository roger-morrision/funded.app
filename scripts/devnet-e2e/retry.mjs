const realSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const TRANSIENT = /\b429\b|too many requests|rate.?limit|fetch failed|timed? ?out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|503|502|504/i;

// Retries a Devnet RPC / API call that failed for a transient reason (the public
// endpoint rate-limits with 429) using exponential backoff. Other errors rethrow at once.
export async function retryTransient(fn, { tries = 5, baseMs = 1_500, sleep = realSleep } = {}) {
  let last;
  for (let attempt = 0; attempt < tries; attempt++) {
    try { return await fn(); } catch (error) {
      last = error;
      if (error?.retryable === false || !TRANSIENT.test(String(error?.message || error)) || attempt === tries - 1) throw error;
      await sleep(baseMs * 2 ** attempt);
    }
  }
  throw last;
}
