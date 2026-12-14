import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {SOLANA_GENESIS} from '../solana-network.js';
import {createSettlementStatusReader} from '../server/settlement-status-reader.mjs';
import {verifyRecordedV3Settlements} from '../server/v3-settlement-status.mjs';
import {createServiceStatusRoutes} from '../server/routes/service-status.mjs';

const address=byte=>new PublicKey(Buffer.alloc(32,byte)).toBase58();
const flush=async()=>{for(let i=0;i<80;i++)await Promise.resolve();};
async function advance(t,ms){while(ms>0){const step=Math.min(ms,1000);t.mock.timers.tick(step);await flush();ms-=step;}}
function delay(ms,signal){return new Promise((resolve,reject)=>{
 const aborted=()=>{clearTimeout(timer);reject(new DOMException('Scan stopped','AbortError'));};
 const timer=setTimeout(()=>{signal.removeEventListener('abort',aborted);resolve();},ms);
 if(signal.aborted)aborted();else signal.addEventListener('abort',aborted,{once:true});
});}

function fixture({progressRetryMs,autoResumeProgress=false,mode='slow',count=39,cluster='devnet'}={}){
 const programId=address(1),mint=address(2),router=address(3),authority=new PublicKey(address(4)),approvedHash='a'.repeat(64);
 const state={collections:{},v3Settlements:{},launches:{[mint]:{mint,cluster:'devnet',onchainVerified:true,creatorWallet:address(5),
  pumpFeeRoute:{scope:'per-mint-v3',verified:true,programId,router,initialAuthority:String(authority),protocolSplit:{}}}}};
 for(let i=0;i<count;i++){
  const signature=bs58.encode(Buffer.alloc(64,i+1)),settlementSignature=bs58.encode(Buffer.alloc(64,i+101)),claimId=Buffer.alloc(32,i+1).toString('hex');
  state.collections[signature]={scope:'per-mint-v3',cluster:'devnet',mint,router,programId,signature,status:'collected',
   collectedLamports:100,onchainVerified:true,attribution:'mint-verified',claimId};
  state.v3Settlements[signature]={status:'finalized',cluster:'devnet',mint,claimId,collectionSignature:signature,
   expectedLamports:'100',settlementSignature,categoryLamports:['100'],authorization:'creator'};
 }
 const calls={runs:0,active:0,peak:0,source:0,sourceCompleted:0,settlement:0},cache=new Map();
 const read=createSettlementStatusReader({...(progressRetryMs===undefined?{}:{progressRetryMs}),autoResumeProgress,
  readSnapshot:async()=>({identity:{cluster},state}),
  verify:async({state,signal,onProgress,onFailure})=>{
   calls.runs++;calls.peak=Math.max(calls.peak,++calls.active);
   try{return await verifyRecordedV3Settlements({state,programId,approvedHash,verifiedProofCache:cache,onProgress,onFailure,
    connection:{getGenesisHash:async()=>SOLANA_GENESIS.devnet},
    readProgram:async()=>({account:{executable:true},sha256:approvedHash}),verifyGlobal:async()=>({verified:true,authority}),
    loadCollection:async({signature})=>{
     calls.source++;if(mode==='rpc-error'||mode==='one-rpc-error'&&signature!==Object.keys(state.collections)[0]
      ||mode==='mixed-rpc-error'&&signature===Object.keys(state.collections)[1])throw Error('RPC read failed');
     await delay(mode==='stall'?60000:7000,signal);calls.sourceCompleted++;const row=state.collections[signature];
     return{signature,claimId:Buffer.from(row.claimId,'hex'),expectedLamports:BigInt(row.collectedLamports),router};
    },
    loadSettlement:async({signature})=>{
     calls.settlement++;await delay(mode==='settlement-stall'?60000:5000,signal);
     const row=Object.values(state.v3Settlements).find(r=>r.settlementSignature===signature);
     return{...row,signature,router};
    }});}finally{calls.active--;}
  }});
 return{read,state,calls,cache};
}
async function poll(t,f){const request=f.read();await flush();await advance(t,250);return request;}

test('one Devnet status visit completes productive bounded scans without callers keeping checkpoints alive',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});
 const resumed=fixture({progressRetryMs:15000,autoResumeProgress:true});
 assert.equal((await poll(t,resumed)).verified,false);
 await advance(t,270000);
 const result=await poll(t,resumed);
 assert.equal(result.verified,true,'A single visit must resume real saved proofs before their five-minute expiry');
 assert.equal(result.checked,39);assert.equal(result.recorded,39);
 assert.equal(resumed.calls.sourceCompleted,39);assert.equal(resumed.cache.size,39);
 assert.equal(resumed.calls.peak,1);
});

test('background continuation stops on RPC failures and on a pass that saves no new proof',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});
 for(const [mode,wantRuns] of [['stall',1],['rpc-error',1],['mixed-rpc-error',1],['settlement-stall',2]]){
  const f=fixture({progressRetryMs:15000,autoResumeProgress:true,mode});
  await poll(t,f);await advance(t,200000);
  assert.equal(f.calls.runs,wantRuns,mode+' must stop background retries');
  const unavailable=await poll(t,f);assert.equal(unavailable.verified,false);
  await advance(t,30000);
 }
});

test('a changed inventory stops a scheduled continuation before it can launch another proof scan',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});
 const f=fixture({progressRetryMs:15000,autoResumeProgress:true});
 await poll(t,f);await advance(t,30000);
 Object.values(f.state.collections)[0].collectedLamports=101;
 await advance(t,200000);assert.equal(f.calls.runs,1);
 assert.equal((await poll(t,f)).verified,false);assert.equal(f.calls.runs,2);
 await advance(t,30000);
});

test('a failed fresh inventory read stops a scheduled continuation without unhandled work',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});let reads=0,runs=0;
 const read=createSettlementStatusReader({autoResumeProgress:true,progressRetryMs:15000,
  readSnapshot:async()=>{if(++reads>1)throw Error('Store offline');return{identity:{cluster:'devnet'},state:{}};},
  verify:async({signal,onProgress})=>{runs++;onProgress();await delay(60000,signal);}});
 await poll(t,{read});await advance(t,200000);assert.equal(runs,1);
 assert.equal((await read()).reason,'snapshot-unavailable');
});

test('continuation work cannot outlive the original five-minute checkpoint horizon',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});let runs=0,active=0,peak=0;
 const read=createSettlementStatusReader({autoResumeProgress:true,progressRetryMs:15000,
  readSnapshot:async()=>({identity:{cluster:'devnet'},state:{}}),
  verify:async({signal,onProgress})=>{runs++;peak=Math.max(peak,++active);onProgress();
   try{await delay(60000,signal);}finally{active--;}}});
 await poll(t,{read});await advance(t,300000);const boundedRuns=runs;
 assert(boundedRuns>1);assert.equal(active,0);assert.equal(peak,1);
 await advance(t,600000);assert.equal(runs,boundedRuns,'Productive callbacks cannot create endless background scans');
});

test('Mainnet status never starts automatic continuations even when explicitly offered progress',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});let runs=0;
 const read=createSettlementStatusReader({autoResumeProgress:true,progressRetryMs:15000,
  readSnapshot:async()=>({identity:{cluster:'mainnet-beta'},state:{}}),
  verify:async({signal,onProgress})=>{runs++;onProgress();await delay(60000,signal);}});
 await poll(t,{read});await advance(t,200000);assert.equal(runs,1);
});

test('stock 30s scans and 60s retry cache starve 39 real proofs; progress retry finishes inside the unchanged five-minute cache',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});
 const ordinary=fixture(),resumed=fixture({progressRetryMs:15000});let completed,finishedAt;
 for(let elapsed=0;elapsed<600000;elapsed+=5000){
  assert.equal((await poll(t,ordinary)).verified,false,'The existing 90s cadence cannot hold every proof fresh');
  if(!completed){const result=await poll(t,resumed);if(result.verified){completed=result;finishedAt=Date.now();}}
  await advance(t,completed?4750:4500);
 }
 assert.equal(completed?.verified,true,'Resumed scans must finish before completed checkpoints expire');
 assert.equal(completed.checked,39);assert.equal(completed.recorded,39);
 assert(finishedAt-1000000<300000);assert.equal(resumed.cache.size,39);
 assert.equal(ordinary.calls.peak,1);assert.equal(resumed.calls.peak,1);
 assert(ordinary.calls.sourceCompleted>39,'The stock cadence rereads expired original proofs');
 assert.equal(resumed.calls.sourceCompleted,39,'Every complete source fits within its existing lifetime');
 t.diagnostic(JSON.stringify({stockRuns:ordinary.calls.runs,stockCompletedSources:ordinary.calls.sourceCompleted,
  resumedRuns:resumed.calls.runs,resumedCompletedSources:resumed.calls.sourceCompleted,finishedAfterMs:finishedAt-1000000}));
});

test('no-progress timeouts and actual RPC failures retain the normal 60s backoff',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});
 for(const mode of ['stall','rpc-error']){
  const f=fixture({progressRetryMs:15000,mode});await poll(t,f);await advance(t,30000);
  const failed=await poll(t,f);assert.equal(failed.verified,false);assert.equal(f.calls.runs,1);
  await advance(t,15000);await poll(t,f);assert.equal(f.calls.runs,1,'No new proof must keep the normal backoff');
  assert.equal(f.cache.size,0);await advance(t,60000);await poll(t,f);assert.equal(f.calls.runs,2);
  await advance(t,30000);
 }
});

test('successful complete proofs retain their full 60s TTL after opting into partial retries',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});const f=fixture({progressRetryMs:15000,count:1});
 await poll(t,f);await advance(t,12000);const complete=await poll(t,f);assert.equal(complete.verified,true);const runs=f.calls.runs;
 await advance(t,16000);assert.equal((await poll(t,f)).verified,true);assert.equal(f.calls.runs,runs);
 await advance(t,45000);await poll(t,f);assert.equal(f.calls.runs,runs+1);
});

test('changed inventory immediately invalidates a partial retry and never publishes the old scan',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});const f=fixture({progressRetryMs:15000});
 await poll(t,f);await advance(t,30000);assert.equal(f.calls.runs,1);
 const row=Object.values(f.state.collections)[0];row.collectedLamports=101;f.state.v3Settlements[row.signature].expectedLamports='101';
 const changed=await poll(t,f);assert.equal(changed.verified,false);assert.equal(f.calls.runs,2,'New input bypasses the old cooldown');
 await advance(t,30000);assert.equal((await poll(t,f)).verified,false);assert.equal(f.calls.peak,1);
});

test('a saved source earns one short retry; reusing it during another stalled settlement earns no further acceleration',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});const f=fixture({progressRetryMs:15000,mode:'settlement-stall',count:1});
 await poll(t,f);await advance(t,30000);const partial=await poll(t,f);
 assert.equal(partial.reason,'verification-timeout');assert.equal(partial.checked,0);assert.equal(partial.verified,false);
 assert.equal(Date.parse(partial.expiresAt)-Date.parse(partial.checkedAt),15000);assert.equal(f.cache.size,1);
 await advance(t,15000);await poll(t,f);assert.equal(f.calls.runs,2);assert.equal(f.calls.source,1,'The exact saved source is reused');
 await advance(t,30000);const stalled=await poll(t,f);
 assert.equal(Date.parse(stalled.expiresAt)-Date.parse(stalled.checkedAt),60000,'Cached source hits are not new progress');
 await advance(t,15000);await poll(t,f);assert.equal(f.calls.runs,2);
});

test('progress arriving after cancellation cannot shorten a no-progress failure backoff',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});let runs=0;
 const read=createSettlementStatusReader({progressRetryMs:15000,readSnapshot:async()=>({identity:{cluster:'devnet'},state:{}}),
  verify:({signal,onProgress})=>{runs++;return new Promise(resolve=>signal.addEventListener('abort',()=>{
   setTimeout(()=>{onProgress();resolve({verified:false,scope:'all-recorded-v3-collections',recorded:0,checked:0,reason:'no-v3-collections'});},1000);
  },{once:true}));}});
 const f={read};await poll(t,f);await advance(t,31000);const failed=await poll(t,f);
 assert.equal(Date.parse(failed.expiresAt)-Date.parse(failed.checkedAt),60000);
 await advance(t,15000);await poll(t,f);assert.equal(runs,1);
});

test('an old inventory finishing after a change cannot publish its proof or bypass the new input scan',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});const f=fixture({progressRetryMs:15000,count:1});
 await poll(t,f);await advance(t,7000);const row=Object.values(f.state.collections)[0];row.collectedLamports=101;
 f.state.v3Settlements[row.signature].expectedLamports='101';assert.equal((await poll(t,f)).verified,false);
 await advance(t,6000);const current=await poll(t,f);assert.equal(current.verified,false);assert.equal(f.calls.runs,2);
 await advance(t,12000);assert.equal((await poll(t,f)).verified,true);assert.equal(f.calls.peak,1);
});

test('the public collection status route opts into progress retries and forwards verifier failures',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});
 t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({result:SOLANA_GENESIS.devnet})}));
 const f=fixture({count:1});let runs=0,response;
 const {handleServiceStatus}=createServiceStatusRoutes({store:{read:async()=>f.state,health:async()=>true},
  solanaCluster:'devnet',solanaRpcUrl:'https://example.invalid',env:{FUNDED_V3_SETTLEMENT_ENABLED:'true'},
  readSettlementEvidence:({signal,onProgress,onFailure})=>{runs++;onProgress();if(runs>1)onFailure();return new Promise((resolve,reject)=>{
   signal.addEventListener('abort',()=>reject(new DOMException('Bounded scan','AbortError')),{once:true});
  });},respond:(_res,_status,data)=>{response=data;}});
 const read=()=>handleServiceStatus({method:'GET'},{},new URL('https://example.invalid/api/status'));
 await poll(t,{read});await advance(t,30000);await poll(t,{read});
 assert.equal(response.settlementEvidence.reason,'verification-timeout');assert.equal(response.settlementVerified,false);
 assert.equal(Date.parse(response.settlementEvidence.expiresAt)-Date.parse(response.settlementEvidence.checkedAt),15000);
 await advance(t,15000);assert.equal(runs,2,'Devnet route resumes without a second status request');
 await poll(t,{read});assert.equal(runs,2);
 await advance(t,30000);await poll(t,{read});
 assert.equal(Date.parse(response.settlementEvidence.expiresAt)-Date.parse(response.settlementEvidence.checkedAt),60000);
});

test('an actual RPC error keeps the normal backoff even when another record saved valid proof progress',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});const f=fixture({progressRetryMs:15000,count:2,mode:'one-rpc-error'});
 await poll(t,f);await advance(t,13000);const failed=await poll(t,f);
 assert.equal(failed.verified,false);assert.equal(failed.checked,2);assert.equal(failed.verifiedRecords,1);assert.equal(failed.failed,1);
 assert.equal(f.cache.size,1);assert.equal(Date.parse(failed.expiresAt)-Date.parse(failed.checkedAt),60000);
 await advance(t,15000);await poll(t,f);assert.equal(f.calls.runs,1);
});

test('an observed RPC error also keeps normal backoff when other records make progress until the deadline',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});const f=fixture({progressRetryMs:15000,mode:'mixed-rpc-error'});
 await poll(t,f);await advance(t,30000);const failed=await poll(t,f);
 assert.equal(failed.reason,'verification-timeout');assert(f.cache.size>0);assert.equal(failed.verified,false);
 assert.equal(Date.parse(failed.expiresAt)-Date.parse(failed.checkedAt),60000,'An observed failure must not accelerate RPC retries');
 await advance(t,15000);await poll(t,f);assert.equal(f.calls.runs,1);
});
