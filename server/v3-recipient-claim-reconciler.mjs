import {Connection} from '@solana/web3.js';
import {createWorkerLifecycle} from './worker-lifecycle.mjs';
import {recoverRecipientV3Claim} from './v3-recipient-claim-recovery.mjs';
import {loadFinalizedV3RewardFunding} from './v3-reward-funding-proof.mjs';
import {requireGenerationBoundaryAdmission} from './devnet-generation-financial-boundary.mjs';

// A creator or referral claim is sent the moment the wallet approves it, but Solana takes
// a few more seconds to finalize it, so the claim request usually ends with the payout
// still "verification-pending". Nothing else checks it again until the person claims
// once more, so the Rewards page kept showing "Claim in progress". This finishes those
// rows in the background with the same recovery a repeated claim runs: only the saved
// payout's exact finalized proof marks it paid, and nothing is ever sent from here.
const LEDGERS=[['v3CreatorWalletPayout','creator-wallet'],['v3ReferralPayouts','referral']];

export function pendingRecipientClaims(state,{now=Date.now(),minAgeMs=10_000,maxAgeMs=2*86_400_000}={}){
  const out=[];
  for(const [ledger,kind] of LEDGERS)for(const [key,row] of Object.entries(state?.[ledger]||{})){
    if(row?.status!=='verification-pending'||!row.signature||!row.collectionSignature||!row.mint||!row.recipient)continue;
    const age=now-Date.parse(row.startedAt||0);
    if(!(age>=minAgeMs&&age<=maxAgeMs))continue;
    const level=kind==='referral'?Number(row.level):null;
    if(kind==='referral'&&!(Number.isInteger(level)&&level>=1&&level<=3&&key===`${row.collectionSignature}:${level}`))continue;
    if(kind==='creator-wallet'&&key!==row.collectionSignature)continue;
    out.push({ledger,kind,key,level,row});
  }
  return out;
}

export async function reconcileRecipientClaims({store,connection,programId,authority,cluster='devnet',now=Date.now(),
  minAgeMs,loadFunding=loadFinalizedV3RewardFunding,logger=console,recover=recoverRecipientV3Claim}){
  const state=await store.read(),done=[];
  for(const {ledger,kind,level,row} of pendingRecipientClaims(state,{now,minAgeMs})){
    const settled=state.v3Settlements?.[row.collectionSignature],launch=state.launches?.[row.mint];
    if(settled?.status!=='finalized'||settled.mint!==row.mint||!launch?.onchainVerified||launch.pumpFeeRoute?.scope!=='per-mint-v3')continue;
    try{
      const answer=await recover({recipientClaim:true,kind,level:kind==='referral'?level:null,claimSession:{wallet:row.recipient},settled,
        collectionSignature:row.collectionSignature,state,store,ledger,solanaCluster:cluster,mint:row.mint,programId,launch,authority,
        claimRead:read=>read({connection}),loadFunding,retryState:async()=>null});
      if(answer?.status===200){
        done.push(row.signature);
        logger.log(JSON.stringify({event:'recipient_claim_reconciled',kind,mint:row.mint,signature:row.signature}));
      }
    }catch(error){
      logger.error(JSON.stringify({event:'recipient_claim_reconcile_failed',kind,reason:String(error?.message||error).slice(0,180)}));
    }
  }
  return done;
}

export function startRecipientClaimReconciler({solanaCluster,solanaRpcUrl,store,v3AuthorityKeypair,env=process.env,
  scheduleInterval=setInterval,cancelInterval=clearInterval,createConnection=url=>new Connection(url,'finalized'),logger=console,generation,loadFunding}){
  requireGenerationBoundaryAdmission(generation);
  const programId=String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID||'').trim();
  if(solanaCluster!=='devnet'||!store||!programId)return null;
  let authority;
  try{authority=v3AuthorityKeypair();}catch{return null;}
  if(!authority?.publicKey)return null;
  const connection=createConnection(solanaRpcUrl);
  const worker=createWorkerLifecycle({name:'recipient-claim-reconciler',scheduleInterval,cancelInterval});
  let running=false;
  const tick=async()=>{
    if(running)return[];
    running=true;
    try{return await reconcileRecipientClaims({store,connection,programId,authority,cluster:solanaCluster,logger,...(loadFunding?{loadFunding}:{})});}
    finally{running=false;}
  };
  worker.interval(tick,15_000).unref();
  return {tick:()=>worker.run(tick),stop:worker.stop,drain:worker.drain};
}
