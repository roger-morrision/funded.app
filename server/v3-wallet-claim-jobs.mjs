import {isDeepStrictEqual} from 'node:util';
import {createClaimJobs} from './v3-claim-jobs.mjs';
import {processLifecycle} from './process-lifecycle.mjs';

const ACTOR=Symbol('bounded-wallet-claim');
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return{promise,resolve};};
// Keep one verified preparation alive while its wallet signs. Incoming signed
// bodies resume that same work; they never start a parallel authority attempt.
export function createWalletClaimJobs({respond,waitMs=25000,maxJobs=32,maxCompleted=0}){
 const actors=new Map(),run=createClaimJobs({waitMs,maxCompleted});
 const progress=target=>target.captured.value?.data?.status==='awaiting-wallet-signature'?target.captured.value:null;
 const json=(res,status,data)=>{if(res?.captured){res.captured.value={status,data};if(data?.status==='awaiting-wallet-signature')res[ACTOR]?.progress.resolve();}else respond(res,status,data);return true;};
 const conflict=res=>json(res,409,{code:'WALLET_CLAIM_CONFLICT',error:'Another wallet approval is already being processed. Recover that original claim.',retryable:true});
 async function runClaimJob({key,input,deadlineAt,start,res,authorizeDelivery}){
  let actor=actors.get(key);
  if(actor){
   if(Date.now()>=actor.deadlineAt)return json(res,409,{code:'WALLET_APPROVAL_EXPIRED',error:'This claim preparation expired. Check its original payment before preparing again.'});
   if(input?.walletSignedTransaction){
    if(actor.input.walletSignedTransaction&&actor.input.walletSignedTransaction!==input.walletSignedTransaction)return conflict(res);
    if(!actor.input.walletSignedTransaction)actor.progress=deferred();
    actor.input.walletSignedTransaction=input.walletSignedTransaction;
    if(actor.target?.captured.value?.data?.status==='awaiting-wallet-signature')delete actor.target.captured.value;
    actor.resume?.();
   }
  }else{
   if(processLifecycle.isSealed('claim')){
    // The shared job cache can still deliver an unconsumed terminal result.
    return run({key,res,respond:json,progress,authorizeDelivery});
   }
   if(actors.size>=maxJobs)return json(res,503,{error:'Claim verification capacity is busy. Retry shortly.',retryable:true});
   actor={input,deadlineAt,started:false,unsignedStart:!input?.walletSignedTransaction,progress:deferred()};actors.set(key,actor);
  }
  try{return await run({key,res,respond:json,progress,progressReady:()=>actor.progress.promise,authorizeDelivery,
   start:async target=>{
    actor.started=true;actor.target=target;target[ACTOR]=actor;
    try{return await start(target);}finally{delete target[ACTOR];clearTimeout(actor.timer);if(actors.get(key)===actor)actors.delete(key);}
   }});
  }finally{if(!actor.started&&actors.get(key)===actor)actors.delete(key);}
 }
 async function awaitWalletInput(res){
  const actor=res?.[ACTOR];if(!actor)return null;
  if(actor.input.walletSignedTransaction){delete res.captured.value;return actor.input;}
  const remaining=actor.deadlineAt-Date.now();
  if(remaining<=0){json(res,409,{code:'WALLET_APPROVAL_EXPIRED',error:'This claim preparation expired.'});return null;}
  return new Promise(resolve=>{
   actor.resume=()=>{clearTimeout(actor.timer);delete res.captured.value;resolve(actor.input);};
   actor.timer=setTimeout(()=>{json(res,409,{code:'WALLET_APPROVAL_EXPIRED',error:'This claim preparation expired.'});resolve(null);},remaining);actor.timer.unref?.();
  });
 }
 const observeClaimJob=({key,trackDelivery})=>{
  const actor=actors.get(key);
  return run.observe({key,trackDelivery,progress,progressReady:()=>actor?.progress.promise,deadlineAt:actor?.deadlineAt});
 };
 return{json,runClaimJob,observeClaimJob,awaitWalletInput,preparationAvailable:res=>res?.[ACTOR]?.unsignedStart===true,
  claimDeadline:res=>res?.[ACTOR]?.deadlineAt??Infinity};
}

// A retained proof is usable only for the same complete stored source history.
// Current balances, program/readiness and original-payment recovery stay fresh.
const scope=(state,mint)=>[state.launches?.[mint],...['collections','v3Settlements'].map(bucket=>
 Object.entries(state[bucket]||{}).filter(([,row])=>row?.mint===mint).sort(([a],[b])=>a.localeCompare(b)))];
export async function resumedClaimState({store,state,mint,ledger,keys}){
 const current=await store.read();
 return{current,original:keys.some(key=>current[ledger]?.[key]),
  changed:!isDeepStrictEqual(scope(state,mint),scope(current,mint))};
}
