import test from 'node:test';import assert from 'node:assert/strict';
import {createHolderSnapshotWorker} from '../../server/holder-snapshot-worker.mjs';
import {snapshotsForPeriod,createHolderHistoryIndexer} from '../../server/holder-history-indexer.mjs';
import {createRewardScheduler} from '../../server/reward-scheduler.mjs';

function fixture(){const state={programs:{mint:{mint:'mint',enabled:true,sampleIntervalSeconds:60}},holderSnapshots:{mint:[]}};
 return{state,store:{read:async()=>structuredClone(state),transaction:async fn=>fn(state)}};}
test('independent holder observer preserves coverage while app and signing are absent',async()=>{
 const {state,store}=fixture();let time=0;
 const indexer={capture:async(mint,ms)=>{const row={mint,at:ms/1000,slot:ms/1000+1,finalized:true,accounts:[]};state.holderSnapshots.mint.push(row);return row;}};
 const worker=createHolderSnapshotWorker({store,indexer,now:()=>time});
 // No app, signer or payout worker runs during this complete reward period.
 for(time=0;time<=360000;time+=30000)await worker.tick();
 assert.equal(state.holderSnapshots.mint.length,7);assert.equal(state.holderIndexerStatus.status,'active');
 assert.equal(snapshotsForPeriod(state.holderSnapshots.mint,60,360,120).length,6);
});
test('observer failure creates no synthetic snapshot and prevents overlapping captures',async()=>{
 const {state,store}=fixture();let finish,calls=0;
 const worker=createHolderSnapshotWorker({store,indexer:{capture:async()=>{calls++;await new Promise(r=>finish=r);throw Error('RPC unavailable');}},now:()=>60000});
 const first=worker.tick(),second=worker.tick();assert.equal(first,second);await new Promise(r=>setImmediate(r));finish();await first;
 assert.equal(calls,1);assert.equal(state.holderSnapshots.mint.length,0);assert.equal(state.holderIndexerStatus.status,'degraded');
 assert.throws(()=>snapshotsForPeriod(state.holderSnapshots.mint,0,60,120),/do not cover/);
});
test('external sampling mode does not recapture or require a signer to observe holders',async()=>{
 const state={};let captures=0;
 const store={read:async()=>structuredClone(state),transaction:async f=>f(state)};
 const scheduler=createRewardScheduler({store,indexer:{capture:async()=>{captures++;}},captureSnapshots:false,
  chain:{cluster:'devnet',readiness:async()=>({constrainedPayouts:false,reasons:['upgrade in progress']})}});
 const result=await scheduler.tick(600);assert.equal(result.status,'unavailable');assert.equal(captures,0);
});

function batchFixture(mints){
 const state={programs:Object.fromEntries(mints.map(m=>[m,{mint:m,enabled:true,sampleIntervalSeconds:60}])),holderSnapshots:{}};
 let transactions=0,failWrites=0;
 const store={read:async()=>structuredClone(state),transaction:async fn=>{
  transactions+=1;if(failWrites>0){failWrites-=1;throw Object.assign(new Error('lock busy'),{code:'EEXIST'});}
  const draft=structuredClone(state);const out=await fn(draft);Object.keys(state).forEach(k=>delete state[k]);Object.assign(state,draft);return out;}};
 const indexer=createHolderHistoryIndexer({connection:{},store});
 return{state,store,indexer,counts:()=>transactions,failNext:n=>{failWrites=n;}};
}
const snap=(mint,slot)=>({mint,slot,at:slot,finalized:true,accounts:[]});
const instant={sleep:async()=>{}};
test('one cycle publishes every observed mint and the status in a single ledger write',async()=>{
 const f=batchFixture(['a','b','c']);
 const indexer={observe:async(mint)=>snap(mint,10),appendSnapshot:f.indexer.appendSnapshot};
 const result=await createHolderSnapshotWorker({store:f.store,indexer,now:()=>100000,...instant}).tick();
 assert.equal(f.counts(),1);assert.equal(result.status,'active');assert.equal(result.captured,3);
 for(const m of ['a','b','c'])assert.equal(f.state.holderSnapshots[m].length,1);
 assert.equal(f.state.holderIndexerStatus.status,'active');
});
test('a mint that cannot be observed degrades the cycle without losing the others',async()=>{
 const f=batchFixture(['a','b','c']);
 const indexer={observe:async(mint)=>{if(mint==='b')throw Error('rpc');return snap(mint,10);},appendSnapshot:f.indexer.appendSnapshot};
 const result=await createHolderSnapshotWorker({store:f.store,indexer,now:()=>100000,...instant}).tick();
 assert.equal(f.counts(),1);assert.equal(result.status,'degraded');assert.equal(result.captured,2);
 assert.deepEqual(result.failures,[{mint:'b',reason:'finalized-holder-indexing-unavailable'}]);
 assert.equal(f.state.holderSnapshots.b,undefined);assert.equal(f.state.holderSnapshots.a.length,1);
});
test('a regressed snapshot fails only its own mint and never rewrites history',async()=>{
 const f=batchFixture(['a','b']);f.state.holderSnapshots.a=[snap('a',50)];
 const indexer={observe:async(mint)=>snap(mint,mint==='a'?40:60),appendSnapshot:f.indexer.appendSnapshot};
 const result=await createHolderSnapshotWorker({store:f.store,indexer,now:()=>1000000,...instant}).tick();
 assert.equal(result.status,'degraded');assert.deepEqual(result.failures.map(r=>r.mint),['a']);
 assert.deepEqual(f.state.holderSnapshots.a.map(r=>r.slot),[50]);assert.equal(f.state.holderSnapshots.b.length,1);
});
test('a contended ledger lock is retried and a repeated slot is not duplicated',async()=>{
 const f=batchFixture(['a']);f.failNext(2);let waits=0;
 const indexer={observe:async(mint)=>snap(mint,10),appendSnapshot:f.indexer.appendSnapshot};
 const worker=createHolderSnapshotWorker({store:f.store,indexer,now:()=>100000,sleep:async()=>{waits+=1;}});
 const result=await worker.tick();
 assert.equal(f.counts(),3);assert.equal(waits,2);assert.equal(result.status,'active');
 assert.equal(f.state.holderSnapshots.a.length,1);
});
test('persistent write failure surfaces so no healthy status is reported',async()=>{
 const f=batchFixture(['a']);f.failNext(99);
 const indexer={observe:async(mint)=>snap(mint,10),appendSnapshot:f.indexer.appendSnapshot};
 await assert.rejects(createHolderSnapshotWorker({store:f.store,indexer,now:()=>100000,writeAttempts:3,...instant}).tick(),/lock busy/);
 assert.equal(f.counts(),3);assert.equal(f.state.holderIndexerStatus,undefined);
});
test('indexer append keeps order, skips a repeated slot and trims history',()=>{
 const idx=createHolderHistoryIndexer({connection:{},store:{},maxSnapshotsPerMint:2});const state={};
 idx.appendSnapshot(state,snap('m',1));idx.appendSnapshot(state,snap('m',1));idx.appendSnapshot(state,snap('m',2));idx.appendSnapshot(state,snap('m',3));
 assert.deepEqual(state.holderSnapshots.m.map(r=>r.slot),[2,3]);
 assert.throws(()=>idx.appendSnapshot(state,snap('m',2)),/order regressed/);
});
