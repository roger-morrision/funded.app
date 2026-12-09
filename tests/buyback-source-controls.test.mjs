import test from 'node:test';import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {collectAndSettleReferral} from '../scripts/devnet-e2e/flows/referral-lifecycle.mjs';
const controls=await import('../scripts/devnet-e2e/buyback-source-controls.mjs').catch(()=>({}));
const key=n=>Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey.toBase58(),source='3cmdgKnkNTXaA8AuLD7SsqzBSF2mrRCZdnKziYw1YLu2UbeJPoj6fHgbKjCFfW9p5RerswSczJmRae8rXYLmu2nu';
function fixture(){
 let now=Date.now();const expected={build:'a'.repeat(40),mint:'Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6',funder:key(1),authority:key(2),keeper:key(3),appId:'b'.repeat(64),workerId:'c'.repeat(64)};
 const iso=()=>new Date(now).toISOString(),stages=['fresh-collection-cost-guard','fresh-settlement-cost-guard','fresh-balance-liability-guard'];
 const cost=()=>({...expected,readOnly:true,costOnly:true,checkedAt:iso(),stages:stages.map(stage=>({stage,startedAt:iso(),checkedAt:iso()})),
  collection:{keeper:expected.keeper,capSatisfied:true,feeLamports:'5000',payerDebitLamports:'5000'},settlement:{authority:expected.authority,capSatisfied:true,authorityMaximumLamports:'4000000'},
  audit:{...expected,checkedAt:iso(),liabilitiesMeasured:true,liabilitiesClear:true,authorityPendingLamports:'0',authorityBalanceLamports:'4000000000',funderBalanceLamports:'120000000'},transactionsSigned:0,transactionsSubmitted:0,ledgerWrites:0});
 const lease={...expected,deadlineAt:new Date(now+285000).toISOString(),caps:{buyLamports:'120000000',authorityLamports:'5000000',keeperLamports:'5000',authorityFloorLamports:'3000000000',holdSeconds:285}};
 const proof=()=>({...expected,checked:true,paused:true,appPaused:false,watchdogActive:true,deadlineAt:lease.deadlineAt,startedAt:iso(),checkedAt:iso()});
 return{expected,cost,lease,proof,now:()=>now,advance:ms=>{now+=ms;}};
}
test('cost admission binds reviewed mint and exact public roles and refuses stale individual guard stages',()=>{
 assert.equal(typeof controls.requireCurrentCostGuard,'function');const f=fixture();assert.equal(controls.requireCurrentCostGuard(f.cost(),f.expected,{now:f.now}).build,f.expected.build);
 for(const change of [r=>r.mint=key(7),r=>r.funder=key(7),r=>r.authority=key(7),r=>r.keeper=key(7),r=>r.collection.keeper=key(7),
  r=>r.settlement.authority=key(7),r=>r.audit.funder=key(7),r=>r.stages[0].startedAt=new Date(f.now()-31000).toISOString(),r=>delete r.stages[1].checkedAt]){
  const row=f.cost();change(row);assert.throws(()=>controls.requireCurrentCostGuard(row,f.expected,{now:f.now}));
 }
});
test('actual collection/settlement helper refreshes cost and exact lease evidence immediately before both POSTs',async()=>{
 assert.equal(typeof controls.installBuybackSourcePostGuards,'function');const f=fixture(),events=[];
 const ctx={env:{},chain:{connection:{getSignatureStatus:async()=>({value:{err:null,confirmationStatus:'finalized'}}),getTransaction:async()=>({slot:10,meta:{err:null}})}},
  api:{post:async path=>{events.push('POST '+path);return path.endsWith('/collect')?{status:200,data:{mint:f.expected.mint,signature:source,status:'collected',onchainVerified:true,collectedLamports:10000}}:
   {status:200,data:{mint:f.expected.mint,collectionSignature:source,status:'finalized',settlementSignature:'4'.repeat(88)}};}}};
 controls.installBuybackSourcePostGuards({ctx,expected:f.expected,getLease:()=>f.lease,refreshCost:async({operation})=>{events.push('cost '+operation);return f.cost();},
  verifyLease:async()=>{events.push('lease');return f.proof();},journal:async()=>{events.push('journal');},now:f.now});
 const result=await collectAndSettleReferral(ctx,f.expected.mint);assert.equal(result.collectionSignature,source);
 assert.deepEqual(events,['cost collect','lease','journal','POST /api/keeper/collect','journal','cost settle','lease','journal','POST /api/keeper/settle-v3','journal']);
 await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}),/Only one/);
});
test('stale refreshed cost or changed/expired lease blocks source POST after every awaited check',async()=>{
 assert.equal(typeof controls.installBuybackSourcePostGuards,'function');
 for(const invalid of ['stage','identity','lease-expired-after-journal','cost-expired-after-journal']){
  const f=fixture();let posts=0;const ctx={api:{post:async()=>{posts++;}}};
  controls.installBuybackSourcePostGuards({ctx,expected:f.expected,getLease:()=>f.lease,now:f.now,
   refreshCost:async()=>{const row=f.cost();if(invalid==='stage')row.stages[0].checkedAt=new Date(f.now()-31000).toISOString();return row;},
   verifyLease:async()=>{const row=f.proof();if(invalid==='identity')row.workerId='d'.repeat(64);return row;},
   journal:async()=>{if(invalid==='lease-expired-after-journal')f.advance(280000);if(invalid==='cost-expired-after-journal')f.advance(31000);}});
  await assert.rejects(ctx.api.post('/api/keeper/collect',{mint:f.expected.mint}));assert.equal(posts,0);
 }
});
test('final buy signing admission rechecks quote and lease after delayed verification awaits',async()=>{
 assert.equal(typeof controls.createBuybackSourceSigningGuard,'function');
 for(const invalid of ['quote','lease']){
  const f=fixture(),quoteExpiresAt=new Date(f.now()+60000).toISOString();
  const guard=controls.createBuybackSourceSigningGuard({expected:f.expected,getLease:()=>f.lease,now:f.now,verifyLease:async()=>{const row=f.proof();f.advance(invalid==='quote'?50000:280000);return row;}});
  await assert.rejects(guard({mint:f.expected.mint,payer:f.expected.funder,quoteExpiresAt}));
 }
});
