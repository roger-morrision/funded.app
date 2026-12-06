import {shouldAttemptV3Buyback} from './v3-buyback-worker-policy.mjs';

// The price signer allows one live signed transaction per fee vault, so a second
// order for the same mint is refused until the previous blockhash has expired
// (about 60-90 seconds on Devnet). Starting it sooner only produces a rejected
// review, a hung call and a ten minute backoff. Wait out the signing window first.
export const SAME_VAULT_SIGNING_COOLDOWN_MS=120_000;

// One execution/reconciliation per cycle keeps heartbeat latency bounded.
// Rotate eligible sources so a slow or repeatedly funded source cannot starve peers.
export async function attemptV3Buyback({pending,priceSignerReady,triggerReached,
  retryAt,mintCooldown=new Map(),lastAttempted=null,request,assertRunning=()=>{},now=Date.now,log=()=>{}}){
  const key=row=>`${row.mint}:${row.sourceCollectionSignature}`;
  const previous=pending.findIndex(row=>key(row)===lastAttempted);
  const rows=previous<0?pending:[...pending.slice(previous+1),...pending.slice(0,previous+1)];
  let deferred=false;
  for(const row of rows){
    assertRunning();
    if(priceSignerReady===false&&row.status!=='verification-pending'){deferred=true;continue;}
    const sourceKey=key(row);
    if(!shouldAttemptV3Buyback(row,{triggerReached,retryAt:retryAt.get(sourceKey)||0,now:now()})){
      if(shouldAttemptV3Buyback(row,{triggerReached,now:now()}))deferred=true;
      continue;
    }
    // Reconciling a recorded signature signs nothing, so only new executions wait.
    const signsNew=row.status!=='verification-pending';
    if(signsNew&&(mintCooldown.get(row.mint)||0)>now()){deferred=true;continue;}
    let executed;
    try{executed=await request(`/api/tokens/${row.mint}/v3-buyback/${row.sourceCollectionSignature}`,'POST');}
    catch(error){
      if(signsNew)mintCooldown.set(row.mint,now()+SAME_VAULT_SIGNING_COOLDOWN_MS);
      retryAt.set(sourceKey,now()+600_000);
      log({event:'v3_buyback_attempt_error',mint:row.mint,source:row.sourceCollectionSignature,
        reason:String(error.message||error).slice(0,240),outcome:'unknown-reconcile-before-retry'});
      return{attemptFailed:true,lastAttempted:sourceKey};
    }
    if(signsNew)mintCooldown.set(row.mint,now()+SAME_VAULT_SIGNING_COOLDOWN_MS);
    const proof=executed.result;
    const finalized=executed.status===200&&proof?.status==='finalized'&&proof.finalized===true
      &&proof.balanceDeltaVerified===true&&proof.burnInstructionVerified===true&&Boolean(proof.signature);
    if(finalized)retryAt.delete(sourceKey);
    else if(executed.status!==503)retryAt.set(sourceKey,now()+600_000);
    log({event:'v3_buyback_attempt',mint:row.mint,source:row.sourceCollectionSignature,status:executed.status,
      signature:finalized?proof.signature:null,
      reason:finalized?null:String(proof?.reason||proof?.error||'Execution unavailable').slice(0,160),
      outcome:finalized?'finalized':executed.status===200&&proof?.status==='paused'?'paused':'pending-or-blocked'});
    return{attemptFailed:!finalized,lastAttempted:sourceKey};
  }
  return{attemptFailed:false,lastAttempted,deferred};
}
