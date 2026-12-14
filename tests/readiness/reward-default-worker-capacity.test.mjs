import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bitmapPayoutFixture} from './reward-bitmap-fixture.mjs';
import {createAutomaticRewardStore} from '../../server/automatic-reward-store.mjs';
import {createRewardScheduler} from '../../server/reward-scheduler.mjs';
import {bitmapPaid,rewardBitmap} from '../../server/reward-rent.mjs';

const USDC='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

// Real production scheduler/chain/journal and fsync-backed store. Account and
// finalized transaction facts are an offline bank, not SBF/consensus evidence.
for(const asset of ['SOL',USDC])test('default bitmap worker pays 33 '+(asset==='SOL'?'SOL':'USDC')+' entitlements over two bounded disk-backed passes',async t=>{
 const f=bitmapPayoutFixture({asset,count:33});f.plan.kind='holder';
 const dir=await mkdtemp(join(tmpdir(),'reward-default-capacity-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const path=join(dir,'ledger.json'),store=createAutomaticRewardStore(path);
 await store.transaction(state=>{state.schedules[f.plan.id]=f.plan;});
 const beforeSend=f.connection.sendRawTransaction.bind(f.connection);let largestWire=0;
 f.connection.sendRawTransaction=async wire=>{
  const row=(await createAutomaticRewardStore(path).read()).schedules[f.plan.id];
  assert(Object.values(row.bitmapPayoutAttempts||{}).some(a=>a.transactionBase64===Buffer.from(wire).toString('base64')));
  largestWire=Math.max(largestWire,wire.length);return beforeSend(wire);
 };
 const execute=()=>createRewardScheduler({store:createAutomaticRewardStore(path),chain:f.chain(),indexer:{},cluster:'devnet',captureSnapshots:false}).execute(200010);
 assert.equal((await execute()).submitted,32);
 let row=(await store.read()).schedules[f.plan.id];
 assert.equal(row.status,'distributing');assert.equal(Object.values(row.payments).filter(p=>p.status==='paid').length,32);
 assert.equal((await execute()).submitted,1);row=(await store.read()).schedules[f.plan.id];
 assert.equal(row.status,'paid');assert.equal(Object.keys(row.payments).length,33);
 const attempts=Object.values(row.bitmapPayoutAttempts);assert(attempts.length>=9);assert.equal(f.sends,attempts.length);
 assert.equal(f.signingCalls,f.sends);assert(largestWire<=1200);
 const included=attempts.flatMap(a=>a.leaves.map(l=>l.index));assert.equal(new Set(included).size,33);assert.equal(included.length,33);
 assert(attempts.every(a=>a.state==='verified'&&a.leaves.length<=4&&Object.keys(a.proofs).length===a.leaves.length));
 for(const leaf of row.manifest.leaves){assert(bitmapPaid(rewardBitmap(f.rows.get(String(f.cycle))),leaf.index));
  const payment=row.payments[leaf.recipient];assert.equal(payment.amountReceived,leaf.amount);assert.equal(payment.payoutTransactionVerified,true);}
 assert.equal(f.rows.get(String(f.cycle)).data.readBigUInt64LE(144),BigInt(row.manifest.totalAmount));
 assert.equal(f.rows.get(String(f.reserve)).data.readBigUInt64LE(72),41n);
 const sends=f.sends,signs=f.signingCalls,paid=structuredClone(row.payments),nonces=f.latestCalls;
 assert.equal((await execute()).submitted,0);row=(await store.read()).schedules[f.plan.id];
 assert.deepEqual(row.payments,paid);assert.equal(f.sends,sends);assert.equal(f.signingCalls,signs);assert.equal(f.latestCalls,nonces);
 t.diagnostic(JSON.stringify({scope:'offline-default-worker-real-chain-journal-disk-synthetic-bank',asset:asset==='SOL'?'SOL':'USDC',count:33,passes:2,signedTransactions:sends,largestWire,networkCalls:0}));
});
