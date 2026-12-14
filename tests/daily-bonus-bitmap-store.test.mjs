import test from 'node:test';import assert from 'node:assert/strict';
import {bitmapPayoutFixture} from './readiness/reward-bitmap-fixture.mjs';
import {payDailyBonusLeaves} from '../server/daily-bonus-payments.mjs';
function fixture(){
 const f=bitmapPayoutFixture(),source={collectionSignature:'source',mint:f.plan.mint},day='qa-day',snapshot={day,hash:'a'.repeat(64),sources:[source]};
 const clone=value=>JSON.parse(JSON.stringify(value));let state=clone({untouched:{value:7},dailyBonusSnapshots:{[day]:{snapshot,status:'snapshotted',payouts:{source:{manifest:f.plan.manifest,cycle:f.plan.cycle,receiptMode:'bitmap',payments:{}}}}}});
 const rewardStore={read:async()=>clone(state),transaction:async fn=>{const draft=clone(state),result=await fn(draft);await f.beforeDailyCommit?.(draft);state=clone(draft);return result;}};
 const run=()=>payDailyBonusLeaves({chain:f.chain(),plan:f.plan,readLedger:rewardStore.read,rewardStore,day,source,snapshot,cluster:'devnet',now:()=>200010});
 return{f,source,day,snapshot,rewardStore,run,state:()=>state,row:()=>state.dailyBonusSnapshots[day].payouts.source};
}
test('daily bonus bitmap batches use the production journal in their exact nested source row',async()=>{
 const {f,run,row,state}=fixture();
 f.beforeSend=wire=>{const current=row();
  assert.equal(Object.values(current.bitmapPayoutAttempts||{}).length,1,'Bonus must use the real durable bitmap journal before transport.');
  assert.equal(Object.values(current.bitmapPayoutAttempts)[0].transactionBase64,Buffer.from(wire).toString('base64'));};
 await run();assert.equal(Object.values(row().payments).length,2);
 assert(Object.values(row().payments).every(p=>p.payoutTransactionVerified));assert.equal(state().untouched.value,7);assert.equal(state().schedules,undefined);
});

test('JSON-roundtripped daily bonus unknown attempts and failed paid publication preserve the exact group across retries',async()=>{
 for(const dropPublication of [false,true]){
  const x=fixture(),{f}=x;f.autoLand=dropPublication;f.transportFailure=true;let fail=dropPublication;
  f.beforeDailyCommit=draft=>{if(fail&&Object.values(draft.dailyBonusSnapshots[x.day].payouts.source.payments).some(p=>p.status==='paid'))throw Error('drop daily paid publication');};
  await assert.rejects(x.run());const attempt=Object.values(x.row().bitmapPayoutAttempts)[0],calls=f.latestCalls;
  assert(attempt);assert.equal(attempt.state,'prepared');assert.equal(Object.keys(x.row().payoutAttempts).length,2);
  await assert.rejects(x.run());assert.equal(f.sends,1);assert.equal(f.signingCalls,1);assert.equal(f.latestCalls,calls);
  if(!dropPublication)f.land();fail=false;await x.run();
  assert.equal(f.sends,1);assert.equal(f.signingCalls,1);assert.equal(f.latestCalls,calls);
  assert(Object.values(x.row().payments).every(p=>p.status==='paid'&&p.signature===attempt.signature&&p.payoutTransactionVerified));
  assert.equal(x.state().untouched.value,7);
 }
});

test('daily bonus adapter rejects changed snapshot, source, manifest and network before a fresh signature',async()=>{
 for(const mutate of [parent=>{parent.snapshot.hash='b'.repeat(64);},parent=>{parent.snapshot.cluster='mainnet-beta';},
  parent=>{parent.snapshot.sources[0].mint='changed';},parent=>{parent.payouts.source.manifest.leaves[0].amount='99';},parent=>{parent.payouts.source.cycle='changed';}]){
  const x=fixture();await x.rewardStore.transaction(state=>mutate(state.dailyBonusSnapshots[x.day]));
  await assert.rejects(x.run());assert.equal(x.f.latestCalls,0);assert.equal(x.f.signingCalls,0);assert.equal(x.f.sends,0);
 }
});

test('daily bonus JSON facade rejects every present malformed payments map before fresh signing or verified publication',async()=>{
 for(const payments of [[],null,false,0,''])for(const duringProof of [false,true]){
  const x=fixture(),{f}=x;
  if(duringProof){f.autoLand=false;await assert.rejects(x.run());f.land();
   f.connection.getTransaction=async()=>{await x.rewardStore.transaction(state=>{state.dailyBonusSnapshots[x.day].payouts.source.payments=payments;});return f.payoutTransaction;};
  }else await x.rewardStore.transaction(state=>{state.dailyBonusSnapshots[x.day].payouts.source.payments=payments;});
  const calls=f.latestCalls,signs=f.signingCalls,sends=f.sends;
  await assert.rejects(x.run(),/payments.*container/);assert.equal(f.latestCalls,calls);assert.equal(f.signingCalls,signs);assert.equal(f.sends,sends);
  assert.deepEqual(x.row().payments,payments);
  if(duringProof)assert(Object.values(x.row().bitmapPayoutAttempts).every(a=>a.state==='prepared'));
 }
});
