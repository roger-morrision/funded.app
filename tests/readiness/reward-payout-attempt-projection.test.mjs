import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutomaticRewardStore} from '../../server/automatic-reward-store.mjs';
import {payoutIntentHash} from '../../server/reward-payout-journal.mjs';
import {expiryObjectHash} from '../../server/reward-expiry-attempt.mjs';
import {historicalPayoutFixture} from './reward-payout-fixture.mjs';
import {expiryExecutionStore} from './reward-expiry-execution-fixture.mjs';

const originalFields=(plan,leaf)=>({cluster:plan.cluster,genesisHash:plan.genesisHash,mint:plan.mint,
  cycle:plan.cycle,cutoffAt:plan.cutoffAt,payoutAt:plan.payoutAt,originalAuthority:plan.originalAuthority,receiptMode:plan.receiptMode||'legacy',
  cycleId:plan.manifest?.cycleId,root:plan.manifest?.root,asset:plan.manifest?.asset,totalAmount:plan.manifest?.totalAmount,
  leafCount:plan.manifest?.leaves?.length,leaf});

test('one-attempt projection preserves the original intent hash and isolates the selected marker',async t=>{
  const f=historicalPayoutFixture(),{store,path}=await expiryExecutionStore(t,f);
  assert.equal(payoutIntentHash(f.plan,f.leaf),expiryObjectHash(originalFields(f.plan,f.leaf)));
  const first=await f.chain().submitLeaf(f.plan,f.leaf,{store});
  const selected=await store.readPayoutAttemptSnapshot(f.plan.id,f.leaf);
  assert.deepEqual(Object.keys(selected).sort(),['attempt','hasAttempt','hasAttempts','intentFields','validAttempts']);
  assert.equal(expiryObjectHash(selected.intentFields),payoutIntentHash(f.plan,f.leaf));
  assert.equal(selected.hasAttempts,true);assert.equal(selected.validAttempts,true);assert.equal(selected.hasAttempt,true);
  assert.equal(selected.attempt.signature,first.signature);
  selected.attempt.signature='mutated-local-copy';
  assert.equal((await store.readPayoutAttemptSnapshot(f.plan.id,f.leaf)).attempt.signature,first.signature);
  let projections=0;
  const narrowed={...createAutomaticRewardStore(path),readPayoutAttemptSnapshot:async(id,leaf)=>{
    projections++;return store.readPayoutAttemptSnapshot(id,leaf);
  },readSchedule:async()=>{throw Error('Whole schedule clone forbidden');},read:async()=>{throw Error('Whole ledger clone forbidden');}};
  const recovered=await f.chain().submitLeaf(f.plan,f.leaf,{store:narrowed,recoveryOnly:true});
  assert.equal(recovered.alreadyPaid,true);assert.equal(recovered.signature,first.signature);
  assert.equal(projections,1);assert.equal(f.sends,1);assert.equal(f.latestCalls,1);
});

test('projection keeps absent, malformed, and changed saved rows fail closed without another send',async t=>{
  const f=historicalPayoutFixture(),{store}=await expiryExecutionStore(t,f);
  const absent=await store.readPayoutAttemptSnapshot(f.plan.id,f.leaf);
  assert.equal(absent.hasAttempts,false);assert.equal(absent.validAttempts,true);assert.equal(absent.hasAttempt,false);
  assert.equal(absent.attempt,undefined);
  await store.transaction(state=>{state.schedules[f.plan.id].payoutAttempts=null;});
  assert.equal((await store.readPayoutAttemptSnapshot(f.plan.id,f.leaf)).validAttempts,false);
  await assert.rejects(f.chain().submitLeaf(f.plan,f.leaf,{store,recoveryOnly:true}),/Corrupt payout attempt container/);
  await store.transaction(state=>{state.schedules[f.plan.id].payoutAttempts={[f.leaf.recipient]:null};});
  const malformed=await store.readPayoutAttemptSnapshot(f.plan.id,f.leaf);
  assert.equal(malformed.hasAttempt,true);assert.equal(malformed.attempt,null);
  await assert.rejects(f.chain().submitLeaf(f.plan,f.leaf,{store,recoveryOnly:true}),/Corrupt saved payout attempt/);
  await store.transaction(state=>{state.schedules[f.plan.id].payoutAttempts={};state.schedules[f.plan.id].manifest.root='0'.repeat(64);});
  await assert.rejects(f.chain().submitLeaf(f.plan,f.leaf,{store,recoveryOnly:true}),/Saved payout schedule changed/);
  assert.equal(f.sends,0);assert.equal(f.latestCalls,0);
});
