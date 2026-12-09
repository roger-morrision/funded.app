import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import bs58 from 'bs58';
import {SOLANA_GENESIS} from '../solana-network.js';
import {createLedgerRepository} from '../server/postgres/ledger.mjs';
import {createServiceStatusRoutes} from '../server/routes/service-status.mjs';
import {verifyRecordedV3Settlements} from '../server/v3-settlement-status.mjs';
import {allocationAuditHash} from '../server/allocation-audit-hash.mjs';

const address=byte=>new PublicKey(Buffer.alloc(32,byte)).toBase58();
const signature=bs58.encode(Buffer.alloc(64,1)),settlementSignature=bs58.encode(Buffer.alloc(64,2));
const flush=async()=>{for(let i=0;i<80;i++)await Promise.resolve();};
async function advance(t,ms){while(ms>0){const step=Math.min(ms,10);t.mock.timers.tick(step);await flush();ms-=step;}}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function fixture(t,{narrow=true,fullDelay=300,cluster='devnet',holdAfterFirst=false}={}){
 const mint=address(2),router=address(3),programId=address(1),authority=new PublicKey(address(4));
 const approvedHash='a'.repeat(64),claimId='b'.repeat(64);
 const state={collections:{[signature]:{scope:'per-mint-v3',cluster,mint,router,programId,signature,status:'collected',
  collectedLamports:100,onchainVerified:true,attribution:'mint-verified',claimId}},
  v3Settlements:{[signature]:{status:'finalized',cluster,mint,claimId,collectionSignature:signature,
   expectedLamports:'100',settlementSignature,categoryLamports:['100'],authorization:'creator'}},
  launches:{[mint]:{mint,cluster,onchainVerified:true,creatorWallet:address(5),pumpFeeRoute:{scope:'per-mint-v3',
   verified:true,programId,router,initialAuthority:String(authority),protocolSplit:{creator:100}}}},
  obligations:{unrelated:{payload:'This bucket is not a settlement verification input.'}}};
 const calls={full:0,narrow:0,verifications:0,inputHashes:[]};let response;
 const inventory=()=>({collections:structuredClone(state.collections),launches:structuredClone(state.launches),
  v3Settlements:structuredClone(state.v3Settlements)});
 const store={health:async()=>true,read:async()=>{calls.full++;await delay(fullDelay);return structuredClone(state);}};
 if(narrow)store.readSettlementStatusInputs=async()=>{calls.narrow++;await delay(70);return inventory();};
 t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({result:SOLANA_GENESIS[cluster]})}));
 const {handleServiceStatus}=createServiceStatusRoutes({store,solanaCluster:cluster,solanaRpcUrl:'https://example.invalid',
  env:{FUNDED_V3_SETTLEMENT_ENABLED:'true'},readSettlementEvidence:async({state:input,signal})=>{
   calls.verifications++;calls.inputHashes.push(allocationAuditHash(input));
   if(holdAfterFirst&&calls.verifications>1)await new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(new DOMException('Bounded scan','AbortError')),{once:true});});
   return verifyRecordedV3Settlements({state:input,cluster,programId,approvedHash,
    connection:{getGenesisHash:async()=>SOLANA_GENESIS[cluster]},
    readProgram:async()=>({account:{executable:true},sha256:approvedHash}),
    verifyGlobal:async()=>({verified:true,authority}),
    loadCollection:async()=>({signature,claimId:Buffer.from(claimId,'hex'),expectedLamports:100n,router}),
    loadSettlement:async()=>({cluster,signature:settlementSignature,claimId,expectedLamports:'100',
     router,categoryLamports:['100'],authorization:'creator'})});
  },respond:(_res,_status,data)=>{response=data;}});
 return{state,mint,calls,store,inventory,read:()=>handleServiceStatus({method:'GET'},{},new URL('https://example.invalid/api/status')),
  response:()=>response};
}
async function poll(t,f){const pending=f.read();await flush();await advance(t,250);await pending;return f.response();}

test('Devnet narrow snapshots publish valid proofs that 300ms full reads hide without changing the frozen inputs',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});
 const legacy=fixture(t,{narrow:false}),narrow=fixture(t);
 assert.equal((await poll(t,legacy)).settlementEvidence.reason,'snapshot-pending');
 await advance(t,400);assert.equal(legacy.calls.verifications,1,'The hidden full-read proof already completed');
 assert.equal((await poll(t,legacy)).settlementEvidence.reason,'snapshot-pending');
 const visible=await poll(t,narrow);
 assert.equal(visible.settlementVerified,true);assert.equal(visible.settlementEvidence.checked,1);
 assert.deepEqual(narrow.calls.inputHashes,legacy.calls.inputHashes,'Both paths freeze exactly the same verification inputs');
 assert.equal(narrow.calls.full,0);assert.equal(narrow.calls.narrow,2);
});

test('settlement status repository reads all three complete input buckets in one consistent database statement',async()=>{
 const data={launches:{mint:{pumpFeeRoute:{policy:'frozen'}}},collections:{claim:{collectedLamports:100}},
  v3Settlements:{claim:{status:'finalized'}}};let queries=0,ready=false;
 const repository=createLedgerRepository({ensureReady:async()=>{ready=true;},pool:{query:async(text,values)=>{
  assert(ready);queries++;assert.match(text,/^SELECT bucket,\s*entity_key,\s*payload FROM state_entities WHERE bucket\s*=\s*ANY\(\$1::text\[\]\)$/);
  assert.deepEqual(values,[['launches','collections','v3Settlements']]);
  return{rows:Object.entries(data).flatMap(([bucket,items])=>Object.entries(items).map(([entity_key,payload])=>({bucket,entity_key,payload})))};
 }}});
 const actual=await repository.readSettlementStatusInputs();
 assert.equal(queries,1);assert.equal(allocationAuditHash(actual),allocationAuditHash(data));
 assert.deepEqual(Object.keys(actual).sort(),['collections','launches','v3Settlements']);
});

test('new collections, settlement changes and launch policy changes invalidate the narrow snapshot proof immediately',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});
 for(const mutate of [
  f=>{const next=bs58.encode(Buffer.alloc(64,3));f.state.collections[next]={...f.state.collections[signature],signature:next};},
  f=>{f.state.v3Settlements[signature].settlementSignature=bs58.encode(Buffer.alloc(64,4));},
  f=>{f.state.launches[f.mint].pumpFeeRoute.protocolSplit.creator=99;},
 ]){
  const f=fixture(t,{holdAfterFirst:true});assert.equal((await poll(t,f)).settlementVerified,true);
  mutate(f);const current=await poll(t,f);assert.equal(current.settlementVerified,false);
  assert.equal(current.settlementEvidence.reason,'verification-pending');assert.equal(f.calls.verifications,2);
  assert.notEqual(f.calls.inputHashes[0],f.calls.inputHashes[1]);assert.equal(f.calls.full,0);
  await advance(t,30000);
 }
});

test('Mainnet status preserves its original full-store read even when a narrow method is available',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});const f=fixture(t,{cluster:'mainnet-beta'});
 assert.equal((await poll(t,f)).settlementEvidence.reason,'snapshot-pending');
 await advance(t,400);assert.equal(f.calls.narrow,0);assert.equal(f.calls.full,2);
});

test('Devnet status remains compatible with stores that do not implement the narrow snapshot method',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});const f=fixture(t,{narrow:false,fullDelay:70});
 assert.equal((await poll(t,f)).settlementVerified,true);assert.equal(f.calls.full,2);assert.equal(f.calls.narrow,0);
 assert.equal((await poll(t,f)).settlementEvidence.cached,true);
});

test('a failed narrow snapshot cannot fall back to an unrelated full-store snapshot or a cached positive proof',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000000});const f=fixture(t);
 assert.equal((await poll(t,f)).settlementVerified,true);
 f.store.readSettlementStatusInputs=async()=>{throw Error('Narrow snapshot unavailable');};
 const failed=await poll(t,f);assert.equal(failed.settlementVerified,false);
 assert.equal(failed.settlementEvidence.reason,'snapshot-unavailable');assert.equal(f.calls.full,0);
});
