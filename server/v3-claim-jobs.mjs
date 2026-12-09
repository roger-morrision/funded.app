// A combined claim verifies every finalized settlement of a token, which can outlast an
// HTTP request on a busy coin. The work runs detached; callers poll the same claim.
export const claimJobResponder=respond=>(res,status,data)=>{
  if(res?.captured)res.captured.value={status,data};else respond(res,status,data);
  return true;
};
export function createClaimJobs({ waitMs = 25_000, keepMs = 120_000 } = {}) {
  const jobs = new Map();
  return async function runClaimJob({ key, start, respond, res, progress, progressReady }) {
    let job = jobs.get(key);
    if (!job) {
      const target = { captured:{} };
      job = { done:false, target };
      const current = job;
      current.promise = Promise.resolve().then(() => start(target))
        .catch(() => { target.captured.value = { status:500, data:{ error:'The combined claim failed. Check it again shortly.' } }; })
        .finally(() => { current.done = true; setTimeout(() => { if (jobs.get(key) === current) jobs.delete(key); }, keepMs).unref?.(); });
      jobs.set(key, current);
    }
    const ready=progress?.(job.target);
    if(!job.done&&ready)return respond(res,ready.status,ready.data);
    let timer;
    await Promise.race([job.promise, new Promise(resolve => { timer = setTimeout(resolve, waitMs); }),
      ...(progressReady?[progressReady(job.target)]:[])]);
    clearTimeout(timer);
    if (job.done) {
      const value = job.target.captured.value || { status:500, data:{ error:'The combined claim did not finish.' } };
      jobs.delete(key);
      return respond(res, value.status, value.data);
    }
    const published=progress?.(job.target);
    if(published)return respond(res,published.status,published.data);
    return respond(res, 202, { status:'verifying', retryable:true,
      message:'Verifying every collection on-chain. Check this claim again in a minute.' });
  };
}
