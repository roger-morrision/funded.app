import { processLifecycle } from './process-lifecycle.mjs';

// A combined claim verifies every finalized settlement of a token, which can outlast an
// HTTP request on a busy coin. The work runs detached; callers poll the same claim.
export const claimJobResponder=respond=>(res,status,data)=>{
  if(res?.captured)res.captured.value={status,data};else respond(res,status,data);
  return true;
};
export function createClaimJobs({ waitMs = 25_000, keepMs = 120_000, maxCompleted = 0 } = {}) {
  const jobs = new Map(), completed = new Map();
  const removeCompleted = key => {
    clearTimeout(completed.get(key)?.expiryTimer);
    completed.delete(key);
  };
  function lookup(key) {
    const job = jobs.get(key) || completed.get(key);
    if (job?.done && Date.now() >= job.expiresAt) {
      jobs.delete(key);
      removeCompleted(key);
      return null;
    }
    return job;
  }
  async function result(job, { progress, progressReady, deadlineAt = Infinity }) {
    if (!job.done) {
      if (Date.now() >= deadlineAt) return null;
      const ready = progress?.(job.target);
      if (ready) return { value:ready, done:false };
      const published = progressReady?.(job.target);
      let timer;
      try {
        await Promise.race([job.promise, new Promise(resolve => {
          timer = setTimeout(resolve, Math.min(waitMs, deadlineAt - Date.now()));
        }), ...(published ? [published] : [])]);
      } finally { clearTimeout(timer); }
    }
    if (job.done) return { done:true, value:job.target.captured.value || { status:500, data:{ error:'The combined claim did not finish.' } } };
    if (Date.now() >= deadlineAt) return null;
    return { done:false, value:progress?.(job.target) || { status:202, data:{ status:'verifying', retryable:true,
      message:'Verifying every collection on-chain. Check this claim again in a minute.' } } };
  }
  function acknowledgeDelivery(job, { value, done }) {
    if (done || value === job.target.captured.value) {
      if (job.done) job.consumed = true;
      else job.deliveredProgress = value;
    }
  }
  async function runClaimJob({ key, start, respond, res, progress, progressReady, authorizeDelivery }) {
    let job = lookup(key);
    if (!job || job.consumed) {
      if (processLifecycle.isSealed('claim')) {
        if (authorizeDelivery && !await authorizeDelivery()) return true;
        return respond(res, 503, { error:'Claim verification is temporarily unavailable. Retry shortly.', retryable:true });
      }
      const target = { captured:{} };
      job = { done:false, target };
      const current = job;
      removeCompleted(key);
      current.promise = processLifecycle.runRoot({ group:'claim', name:'claim-job' }, async () => {
        try {
          await Promise.resolve().then(() => start(target));
        } catch {
          target.captured.value = { status:500, data:{ error:'The combined claim failed. Check it again shortly.' } };
        } finally {
          current.done = true;
          current.expiresAt = Date.now() + keepMs;
          current.expiryTimer = setTimeout(() => {
            if (jobs.get(key) === current) jobs.delete(key);
            if (completed.get(key) === current) completed.delete(key);
          }, keepMs);
          current.expiryTimer.unref?.();
          if (maxCompleted > 0) {
            // An approval can reach execute just before this job finishes. A
            // later terminal receipt is still available to legacy execute polls.
            if (current.deliveredProgress && current.deliveredProgress === target.captured.value) current.consumed = true;
            delete current.deliveredProgress;
            jobs.delete(key);
            completed.set(key, current);
            if (completed.size > maxCompleted) removeCompleted(completed.keys().next().value);
          }
        }
      });
      jobs.set(key, current);
    }
    const outcome = await result(job, { progress, progressReady });
    // The caller owns the refusal response. A refused waiter cannot consume the shared result.
    if (authorizeDelivery && !await authorizeDelivery()) return true;
    if (maxCompleted > 0) acknowledgeDelivery(job, outcome);
    else if (outcome.done && jobs.get(key) === job) {
      clearTimeout(job.expiryTimer);
      jobs.delete(key);
    }
    const { value } = outcome;
    return respond(res, value.status, value.data);
  }
  runClaimJob.observe = async ({ key, trackDelivery = false, ...options }) => {
    const job = lookup(key);
    const outcome = job ? await result(job, options) : null;
    if (!outcome) return null;
    if (!trackDelivery || maxCompleted <= 0) return outcome.value;
    // The status handler acknowledges delivery only after its final authorization check.
    return { ...outcome.value, acknowledgeDelivery: () => acknowledgeDelivery(job, outcome) };
  };
  return runClaimJob;
}
