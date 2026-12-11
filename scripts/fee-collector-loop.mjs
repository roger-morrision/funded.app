import {WorkerStoppingError} from './worker-lifecycle.mjs';

// Continue only after verified progress. Collection, settlement and payout can
// then advance without waiting a full idle interval between each dependency.
// Errors and uncertain outcomes return to the normal wake/backoff policy.
// Default window: 1 minute on Devnet, 5 minutes on Mainnet. The env value overrides.
export function feeCollectionIntervalMs(env=process.env){
  const raw=env.FUNDED_FEE_COLLECTION_MIN_INTERVAL_MS;
  if(raw!==undefined&&raw!==''&&Number.isFinite(Number(raw)))return Math.max(0,Number(raw));
  return env.SOLANA_CLUSTER==='devnet'?60_000:300_000;
}

// Each collection creates one settlement; the X reward is funded when the X user claims. A per-mint window
// batches fees so a busy token yields one reward per window, not one per burst.
export async function collectFeeCandidates({candidates,pausedMints,lifecycle,request,minimumLamports,onError,
  minIntervalMs=0,lastCollectedAt=new Map(),now=()=>Date.now(),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),onProgress}){
  let collected=0,errors=0,checked=0;
  for(const candidate of candidates){
    lifecycle.assertRunning();
    candidateWork:{
    if(pausedMints.has(candidate.mint)||candidate.collectionStatus
      &&!['complete','nothing-to-collect','no-fees','retryable-before-submission'].includes(candidate.collectionStatus))break candidateWork;
    if(minIntervalMs>0&&now()-(lastCollectedAt.get(candidate.mint)??-Infinity)<minIntervalMs)break candidateWork;
    const failed=async(error,stage)=>{
      if(error instanceof WorkerStoppingError)throw error;
      errors++;await onError({mint:candidate.mint,stage,error});
      lifecycle.assertRunning();
    };
    try{
      const path=`/api/tokens/${encodeURIComponent(candidate.mint)}/fee-activity?view=balance`;
      let activity;
      try{activity=await request(path);}
      catch(error){
        const transient=[502,503,504].includes(error.status)
          ||error.name==='TypeError'&&/fetch failed|failed to fetch/i.test(error.message)
          ||error.name==='TimeoutError';
        if(!transient)throw error;
        await wait(500);lifecycle.assertRunning();activity=await request(path);
      }
      const pump=activity.overview?.pump;
      if(activity.overview?.available!==true||pump?.status!=='confirmed'||!/^\d+$/.test(String(pump.accruedLamports)))break candidateWork;
      if(BigInt(pump.accruedLamports)<minimumLamports(candidate.mint))break candidateWork;
    }catch(error){await failed(error,'fee-read');break candidateWork;}
    // A retried read and a collection have separate bounded awaits. Publish the
    // real read completion outside either financial error handler.
    if(onProgress){lifecycle.assertRunning();await onProgress({stage:'fee-read',checked,collected,errors});}
    lifecycle.assertRunning();
    try{
      // Never retry a submission within this scan. The API records uncertain
      // outcomes, and subsequent candidate snapshots exclude those mints.
      const result=await request('/api/keeper/collect',{mint:candidate.mint});
      if(result.scope==='per-mint-v3'&&result.status==='collected'&&result.onchainVerified===true&&result.signature){collected++;lastCollectedAt.set(candidate.mint,now());}
    }catch(error){await failed(error,'collection');}
    }
    // Persistence is outside the financial error handler: never retry or classify
    // an already admitted financial request because operational progress failed.
    if(onProgress){lifecycle.assertRunning();await onProgress({stage:'candidate',checked:++checked,collected,errors});}
  }
  return {collected,errors};
}

export async function runFeeCollectorLoop({lifecycle,once=false,shouldRun,tick,onError}){
  let followup=false;
  while(!lifecycle.stopped){
    if(!once&&!followup&&!await shouldRun()){
      await lifecycle.wait(5000);continue;
    }
    followup=false;
    try{
      const result=await tick();
      followup=result?.status==='ready'&&result.settlementErrors===0
        &&['collected','settled','disbursed'].some(key=>Number.isSafeInteger(result[key])&&result[key]>0);
    }catch(error){await onError(error);}
    if(once||lifecycle.stopped)break;
    await lifecycle.wait(5000);
  }
}
