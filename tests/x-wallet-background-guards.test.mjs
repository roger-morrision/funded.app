import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm,realpath} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,dirname} from 'node:path';
import {createAutomaticRewardStore} from '../server/automatic-reward-store.mjs';import {createRewardScheduler} from '../server/reward-scheduler.mjs';
import {cleanupPaidSchedules} from '../server/reward-rent.mjs';
import {createPayoutFixture} from './readiness/reward-payout-fixture-core.mjs';import {devnetPayoutContext} from './readiness/devnet-payout-context.mjs';
async function storeFor(t,plan){const base=await realpath(tmpdir()),dir=await mkdtemp(join(base,'x-wallet-background-'));t.after(async()=>{const p=await realpath(dir);assert.equal(dirname(p),base);await rm(p,{recursive:true});});const store=createAutomaticRewardStore(join(dir,'ledger.json'));await store.transaction(s=>{s.schedules[plan.id]=structuredClone(plan);});return store;}
test('actual authority-only chain cannot create a new X payout without wallet approval',async t=>{
 t.mock.method(globalThis,'fetch',async()=>assert.fail('No network.'));const f=createPayoutFixture(devnetPayoutContext());f.plan.kind='x';f.plan.feePayerMode='recipient-wallet-v1';const store=await storeFor(t,f.plan);
 let result;try{result=await f.chain().submitLeaf(f.plan,f.leaf,{store});}catch{}
 assert.equal(f.sends,0);assert.notEqual(result?.payoutTransactionVerified,true);
});
test('background due X schedules cannot create cycles payouts or fresh expiry transactions',async t=>{
 const f=createPayoutFixture(devnetPayoutContext());f.plan.kind='x';const store=await storeFor(t,{...f.plan,status:'prepared'});let fresh=0;
 const chain={cluster:'devnet',readiness:async()=>({constrainedPayouts:true}),ensureCycle:async()=>{fresh++;return{address:String(f.cycle)};},submitLeaf:async(_p,_l,o)=>{if(!o?.recoveryOnly)fresh++;throw Error('No fresh X payout.');},expireCycle:async(_p,o)=>{if(!o?.recoveryOnly)fresh++;throw Error('No fresh X expiry.');}};
 const scheduler=createRewardScheduler({store,chain,indexer:{capture:async()=>assert.fail('No X indexing.')},captureSnapshots:false});await scheduler.execute(200010);assert.equal(fresh,0);
 await scheduler.execute(900000);assert.equal(fresh,0);
});
test('automatic paid receipt cleanup excludes X while retaining ordinary non-X cleanup',async t=>{
 const f=createPayoutFixture(devnetPayoutContext()),store=await storeFor(t,{...f.plan,kind:'x',status:'paid'});let cleanups=0;
 const chain={cluster:'devnet',cleanupReceipts:async()=>{cleanups++;return{complete:true};}};
 await cleanupPaidSchedules({store,chain});assert.equal(cleanups,0);
 await store.transaction(s=>{s.schedules[f.plan.id].kind='holder';});await cleanupPaidSchedules({store,chain});assert.equal(cleanups,1);
});
test('direct X cleanup refuses before network and X expiry without an original never signs',async t=>{
 const f=createPayoutFixture(devnetPayoutContext());f.plan.kind='x';const store=await storeFor(t,f.plan),chain=f.chain();
 const before=f.latestCalls,read=f.connection.getAccountInfo;let reads=0;f.connection.getAccountInfo=async()=>{reads++;assert.fail('X cleanup must refuse before network.');};
 await assert.rejects(chain.cleanupReceipts(f.plan),e=>e.code==='X_WALLET_ORIGINAL_PENDING');assert.equal(reads,0);f.connection.getAccountInfo=read;
 await chain.expireCycle(f.plan,{store});assert.equal(f.sends,0);assert.equal(f.latestCalls,before);
});
test('new X direct schedules freeze explicit wallet fee identity while old schedules cannot be silently converted',async t=>{
 const f=createPayoutFixture(devnetPayoutContext()),store=await storeFor(t,f.plan),scheduler=createRewardScheduler({store,chain:{cluster:'devnet'},indexer:{}});
 const input={kind:'x',id:'fresh-X-source',mint:String(f.mint),recipient:String(f.recipient),asset:'SOL',amount:'200',fundingSignature:'funded-original',balanceDeltaVerified:true,fundedAt:1000,feePayerMode:'recipient-wallet-v1',xClaim:{wallet:String(f.recipient),userId:'123',sourceHash:'b'.repeat(64)}};
 const row=await scheduler.recordDirectFunded(input);assert.equal(row.feePayerMode,'recipient-wallet-v1');assert.deepEqual(row.xClaim,input.xClaim);assert.equal(row.cluster,'devnet');
 const reordered={...input,xClaim:Object.fromEntries(Object.entries(input.xClaim).reverse())};assert.equal((await scheduler.recordDirectFunded(reordered)).id,row.id);
 await assert.rejects(scheduler.recordDirectFunded({...input,xClaim:{...input.xClaim,sourceHash:'c'.repeat(64)}}));
 const legacy=await scheduler.recordDirectFunded({...input,id:'old-X-source',feePayerMode:undefined,xClaim:undefined});
 const recovered=await scheduler.recordDirectFunded({...input,id:'old-X-source'});assert.equal(recovered.feePayerMode,undefined);assert.equal(recovered.createdAt,legacy.createdAt);
});
