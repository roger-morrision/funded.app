import {readLockedRewardProjection} from './reward-locked-projection.mjs';

// Free and shared RPC endpoints rate-limit in bursts, so a snapshot is retried briefly. On Devnet a mint only
// pauses distributions once its last good snapshot is older than three sample intervals; Mainnet never relaxes.
export async function captureSnapshotWithRetry({indexer,store,config,now,cluster,retryMs=1500,attempts=3}){
  let failure=null;
  for(let attempt=0;attempt<attempts;attempt+=1){
    try{return {snapshot:await indexer.capture(config.mint,now*1000),failure:null};}
    catch(error){failure=error;if(attempt<attempts-1)await new Promise(resolve=>setTimeout(resolve,retryMs*(attempt+1)));}
  }
  const last=await readLockedRewardProjection(store,state=>state.holderSnapshots?.[config.mint]?.at?.(-1));
  console.error(JSON.stringify({event:'holder_snapshot_failed',mint:config.mint,
    reason:String(failure?.message||failure).replace(/https?:\/\/[^\s"']+/g,'[redacted-url]').slice(0,240)}));
  const tolerated=cluster==='devnet'&&last&&now-last.at<=config.sampleIntervalSeconds*3;
  return {snapshot:null,failure:tolerated?null:{mint:config.mint,reason:'finalized-holder-indexing-unavailable'}};
}
