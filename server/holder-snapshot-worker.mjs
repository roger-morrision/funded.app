// Sampling has its own process so app restarts and slow payout signing cannot
// create holes in finalized holder history. This worker never signs or pays.
const UNAVAILABLE='finalized-holder-indexing-unavailable';
export function createHolderSnapshotWorker({store,indexer,now=Date.now,writeAttempts=4,
  sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}) {
  let running=null;
  const batched=typeof indexer.observe==='function'&&typeof indexer.appendSnapshot==='function';
  // Every ledger write rewrites the whole file, so a cycle observes all mints over RPC
  // first and publishes every snapshot plus the status in one transaction. A contended
  // lock is retried; a retry re-reads the ledger and repeated slots are skipped.
  async function publish(observed,baseFailures) {
    let lastError;
    for(let attempt=1;attempt<=writeAttempts;attempt+=1) {
      let result;
      try {
        await store.transaction(current=>{
          const failures=[...baseFailures];let captured=0;
          for(const snapshot of observed) {
            try {indexer.appendSnapshot(current,snapshot);captured+=1;}
            catch {failures.push({mint:snapshot.mint,reason:UNAVAILABLE});}
          }
          result={status:failures.length?'degraded':'active',checkedAt:new Date(now()).toISOString(),captured,failures};
          current.holderIndexerStatus=result;
        });
        return result;
      } catch(error) {lastError=error;if(attempt<writeAttempts)await sleep(250*attempt);}
    }
    throw lastError;
  }
  async function capture() {
    const state=await store.read(),due=[];
    for(const config of Object.values(state.programs||{}).filter(row=>row.enabled)) {
      const at=Math.floor(now()/1000),last=state.holderSnapshots?.[config.mint]?.at(-1);
      if(last&&at-last.at<config.sampleIntervalSeconds)continue;
      due.push(config);
    }
    if(batched) {
      const observed=[],failures=[];
      for(const config of due) {
        try {observed.push(await indexer.observe(config.mint,now()));}
        catch {failures.push({mint:config.mint,reason:UNAVAILABLE});}
      }
      return publish(observed,failures);
    }
    const captured=[],failures=[];
    for(const config of due) {
      try {captured.push(await indexer.capture(config.mint,now()));}
      catch {failures.push({mint:config.mint,reason:UNAVAILABLE});}
    }
    const result={status:failures.length?'degraded':'active',checkedAt:new Date(now()).toISOString(),
      captured:captured.length,failures};
    await store.transaction(current=>{current.holderIndexerStatus=result;});
    return result;
  }
  return {tick(){if(!running)running=capture().finally(()=>{running=null;});return running;}};
}
