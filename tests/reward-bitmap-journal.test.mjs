import test from 'node:test';import assert from 'node:assert/strict';
import {Transaction,PublicKey} from '@solana/web3.js';
import {bitmapPayoutFixture} from './readiness/reward-bitmap-fixture.mjs';
import {payRewardSchedule} from '../server/reward-schedule-payments.mjs';
import {createRewardScheduler} from '../server/reward-scheduler.mjs';
import {getAssociatedTokenAddressSync,TOKEN_PROGRAM_ID} from '@solana/spl-token';
const USDC='4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const run=f=>payRewardSchedule({store:f.store,chain:f.chain(),plan:structuredClone(f.state().schedules[f.plan.id]),batch:true});
const shared=f=>Object.values(f.state().schedules[f.plan.id].bitmapPayoutAttempts||{});

for(const asset of ['SOL',USDC])test(`default bitmap ${asset==='SOL'?'SOL':'USDC'} batch persists the exact signed group before transport and publishes every leaf atomically`,async()=>{
 const f=bitmapPayoutFixture({asset});let checked=false;
 f.beforeSend=wire=>{const attempts=shared(f);assert.equal(attempts.length,1,'No signed bitmap wire may reach transport before durable journal.');
  assert.equal(attempts[0].transactionBase64,Buffer.from(wire).toString('base64'));assert.equal(attempts[0].leaves.length,2);checked=true;};
 assert.equal(await run(f),2);assert(checked);assert.equal(f.sends,1);assert.equal(shared(f)[0].state,'verified');
 const plan=f.state().schedules[f.plan.id];assert.equal(Object.values(plan.payments).filter(p=>p.status==='paid').length,2);
 assert(Object.values(plan.payoutAttempts).every(a=>a.state==='verified'&&a.mode==='bitmap'));
 const calls=f.latestCalls;await run(f);assert.equal(f.sends,1);assert.equal(f.latestCalls,calls);
});

test('unknown bitmap submission survives a fresh chain without replacement, then reconciles the entire original batch',async()=>{
 const f=bitmapPayoutFixture();f.autoLand=false;f.transportFailure=true;await run(f);
 const attempt=shared(f)[0];assert(attempt,'An ambiguous submitted batch must retain its original wire.');const calls=f.latestCalls,signs=f.signingCalls;
 await f.store.transaction(state=>{state.schedules[f.plan.id].bitmapPreparation={version:1,owner:'expired-worker',intentHash:'a'.repeat(64),until:1};});
 await run(f);assert.equal(f.sends,1);assert.equal(f.latestCalls,calls);assert.equal(f.signingCalls,signs);assert.equal(shared(f)[0].transactionBase64,attempt.transactionBase64);
 assert(Object.values(f.state().schedules[f.plan.id].payments).every(p=>p.status!=='paid'));
 f.land();f.transportFailure=false;await run(f);assert.equal(f.sends,1);assert.equal(f.latestCalls,calls);
 assert(Object.values(f.state().schedules[f.plan.id].payments).every(p=>p.status==='paid'&&p.signature===attempt.signature));
});

test('the literal default scheduler execute() recovers its original bitmap group before any replacement signing',async()=>{
 const f=bitmapPayoutFixture();f.autoLand=false;
 const execute=()=>createRewardScheduler({store:f.store,chain:f.chain(),indexer:{},cluster:'devnet',captureSnapshots:false}).execute(200010);
 await execute();assert.equal(shared(f).length,1);assert.equal(f.signingCalls,1);const calls=f.latestCalls;
 await execute();assert.equal(f.latestCalls,calls);assert.equal(f.signingCalls,1);assert.equal(f.sends,1);
 f.land();await execute();const row=f.state().schedules[f.plan.id];assert.equal(row.status,'paid');assert(Object.values(row.payments).every(p=>p.payoutTransactionVerified));
 await execute();assert.equal(f.sends,1);assert.equal(f.signingCalls,1);
});

test('single bitmap submitLeaf uses the same durable group journal and read-only recovery',async()=>{
 const f=bitmapPayoutFixture(),leaf=f.plan.manifest.leaves[0];f.autoLand=false;
 await assert.rejects(f.chain().submitLeaf(f.plan,leaf,{store:f.store}),/reconciliation/);assert.equal(shared(f).length,1);assert.equal(shared(f)[0].leaves.length,1);
 const calls=f.latestCalls;await assert.rejects(f.chain().submitLeaf(f.plan,leaf,{store:f.store,recoveryOnly:true}),/reconciliation/);
 assert.equal(f.latestCalls,calls);assert.equal(f.signingCalls,1);f.land();
 const result=await f.chain().submitLeaf(f.plan,leaf,{store:f.store,recoveryOnly:true});assert(result.payoutTransactionVerified);assert.equal(f.signingCalls,1);
});

test('USDC bitmap proof accounts for exactly one missing ATA plus fee and both token credits',async()=>{
 const f=bitmapPayoutFixture({asset:USDC}),leaf=f.plan.manifest.leaves[0],ata=getAssociatedTokenAddressSync(new PublicKey(USDC),new PublicKey(leaf.recipient),true,TOKEN_PROGRAM_ID);
 f.tokens.set(String(ata),0n);f.balances.set(String(ata),1000);const before=f.balances.get(String(f.operator));
 assert.equal(await run(f),2);assert.equal(before-f.balances.get(String(f.operator)),6000);assert.equal(f.tokens.get(String(f.vaultToken)),700n);
 for(const row of Object.values(f.state().schedules[f.plan.id].payments))assert.equal(row.amountReceived,row.amount);
});

test('failed, incomplete and changed finalized transaction evidence never publishes an unpaid bitmap member',async()=>{
 for(const mutate of [
  f=>{f.connection.getSignatureStatuses=async()=>({context:{slot:f.slot},value:[{slot:f.slot,err:{InstructionError:[0,'failed']},confirmationStatus:'finalized'}]});},
  f=>{f.payoutTransaction.meta.err={InstructionError:[0,'failed']};},f=>{f.payoutTransaction.blockTime=1;},
  f=>{f.payoutTransaction.transaction.signatures=['2'.repeat(88)];},f=>{f.payoutTransaction.meta.postBalances[0]--;},
  f=>{f.payoutTransaction.transaction.message.instructions[1].data='11111111';},
  f=>{const keys=f.payoutTransaction.transaction.message.accountKeys,index=keys.findIndex(k=>String(k)===f.plan.manifest.leaves[0].recipient);f.payoutTransaction.meta.postBalances[index]--;},
  f=>{f.rows.get(String(f.cycle)).data[178]&=~1;},f=>{f.connection.getTransaction=async()=>null;},
 ]){
  const f=bitmapPayoutFixture();f.autoLand=false;await run(f);f.land();mutate(f);const calls=f.latestCalls;
  await run(f);assert.equal(f.sends,1);assert.equal(f.signingCalls,1);assert.equal(f.latestCalls,calls);
  assert(Object.values(f.state().schedules[f.plan.id].payments).every(p=>p.status!=='paid'));
 }
});

test('the four-recipient bitmap bound retains one exact wire and every included member proof',async()=>{
 const f=bitmapPayoutFixture({count:4});assert.equal(await run(f),4);assert.equal(f.sends,1);assert.equal(f.signingCalls,1);
 assert.equal(shared(f)[0].leaves.length,4);assert.equal(Object.keys(shared(f)[0].proofs).length,4);
 assert(Object.values(f.state().schedules[f.plan.id].payments).every(p=>p.batch.recipients===4&&p.payoutTransactionVerified));
});

test('lost acknowledgement and dropped paid publication retain one attempt and cannot create another signature',async()=>{
 const f=bitmapPayoutFixture();f.transportFailure=true;let fail=true;
 f.beforeCommit=draft=>{if(fail&&Object.values(draft.schedules[f.plan.id].payments).some(p=>p.status==='paid'))throw Error('disk publication unavailable');};
 assert.equal(await run(f),0);assert.equal(shared(f).length,1);assert.equal(shared(f)[0].state,'prepared');
 assert(Object.values(f.state().schedules[f.plan.id].payments).every(p=>p.status!=='paid'));const calls=f.latestCalls;fail=false;
 await run(f);assert.equal(f.sends,1);assert.equal(f.latestCalls,calls);assert(Object.values(f.state().schedules[f.plan.id].payments).every(p=>p.status==='paid'));
});

test('bitmap writes require a durable store before blockhash or signing',async()=>{
 const f=bitmapPayoutFixture();await assert.rejects(f.chain().submitLeaves(f.plan,f.plan.manifest.leaves),/durable|store/i);
 assert.equal(f.latestCalls,0);assert.equal(f.sends,0);
});

test('present malformed payments maps stop bitmap preparation before blockhash or signature',async()=>{
 for(const payments of [[],null,false,0,'']){
  const f=bitmapPayoutFixture();await f.store.transaction(state=>{state.schedules[f.plan.id].payments=payments;});
  await run(f).catch(()=>{});assert.equal(f.latestCalls,0);assert.equal(f.signingCalls,0);assert.equal(f.sends,0);assert.equal(shared(f).length,0);
 }
});

test('a payments map corrupted during final proof cannot commit verified attempts or member payments',async()=>{
 for(const payments of [[],null,false,0,'']){
  const f=bitmapPayoutFixture();f.autoLand=false;await run(f);f.land();const calls=f.latestCalls;
  f.connection.getTransaction=async()=>{await f.store.transaction(state=>{state.schedules[f.plan.id].payments=payments;});return f.payoutTransaction;};
  await assert.rejects(f.chain().submitLeaf(f.plan,f.plan.manifest.leaves[0],{store:f.store,recoveryOnly:true}),/payments.*container/);
  assert.equal(shared(f)[0].state,'prepared');assert(Object.values(f.state().schedules[f.plan.id].payoutAttempts).every(a=>a.state==='prepared'));
  assert.deepEqual(f.state().schedules[f.plan.id].payments,payments);assert.equal(f.latestCalls,calls);assert.equal(f.signingCalls,1);assert.equal(f.sends,1);
 }
});

test('two concurrent bitmap workers cannot both prepare or sign the same unpaid group',async()=>{
 const f=bitmapPayoutFixture();let release,entered,simulations=0;const waiting=new Promise(resolve=>{entered=resolve;});
 f.connection.simulateTransaction=async()=>{if(++simulations===1){entered();await new Promise(resolve=>{release=resolve;});}return{value:{err:null,unitsConsumed:10000}};};
 const first=run(f);await waiting;const calls=f.latestCalls;
 await run(f).catch(()=>{});assert.equal(f.latestCalls,calls,'A concurrent owner must stop before another blockhash.');assert.equal(f.signingCalls,0);
 release();assert.equal(await first,2);assert.equal(f.signingCalls,1);assert.equal(f.sends,1);
});

test('a different included leaf changing during single-member recovery prevents publication of the entire batch',async()=>{
 const f=bitmapPayoutFixture();f.autoLand=false;await run(f);f.land();
 f.connection.getTransaction=async()=>{await f.store.transaction(state=>{state.schedules[f.plan.id].manifest.leaves[1].amount='99';});return f.payoutTransaction;};
 await assert.rejects(f.chain().submitLeaf(f.plan,f.plan.manifest.leaves[0],{store:f.store,recoveryOnly:true}));
 assert(Object.values(f.state().schedules[f.plan.id].payments).every(p=>p.status!=='paid'));assert.equal(f.signingCalls,1);
});

test('corrupt attempt, partial ownership, authority and frozen leaf mutations fail closed without replacement',async()=>{
 for(const mutate of [
  (row,a)=>{delete row.payoutAttempts[a.leaves[1].recipient];},(row,a)=>{a.signature='2'.repeat(88);},
  (row,a)=>{a.transactionBase64=Transaction.from(Buffer.from(a.transactionBase64,'base64')).serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64')+'\n';},
  (row,a)=>{a.programDataSha256='f'.repeat(64);},(row,a)=>{a.blockhash=String(new PublicKey(Buffer.alloc(32,9)));},
  (row,a)=>{delete row.payoutAttempts;delete a.leaves;},row=>{row.bitmapPayoutAttempts=[];},row=>{row.payoutAttempts=[];},
  row=>{row.cutoffAt++;},row=>{row.cycle=String(new PublicKey(Buffer.alloc(32,8)));},row=>{row.manifest.leaves[0].amount='99';}]){
  const f=bitmapPayoutFixture();f.autoLand=false;await run(f);const attempt=shared(f)[0];assert(attempt);const calls=f.latestCalls;
  await f.store.transaction(state=>mutate(state.schedules[f.plan.id],Object.values(state.schedules[f.plan.id].bitmapPayoutAttempts)[0]));
  await run(f).catch(()=>{});assert.equal(f.sends,1);assert.equal(f.latestCalls,calls);assert(Object.values(f.state().schedules[f.plan.id].payments).every(p=>p.status!=='paid'));
 }
});
