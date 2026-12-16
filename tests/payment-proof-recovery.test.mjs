import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaymentHistoryReader} from '../server/payment-history.mjs';
import {PublicKey} from '@solana/web3.js';
import {batchWithdrawalId,paymentReceiptLamports} from '../server/v3-batch-funding.mjs';
import {processLifecycle} from '../server/process-lifecycle.mjs';
import {ownProcessStore} from '../server/process-store-ownership.mjs';
import * as paymentHistoryModule from '../server/payment-history.mjs';
import {xBatchId} from '../server/v3-x-claim-batch.mjs';
import {deriveFeeRouter} from '../fee-router.js';
import {paymentHistoryV3Fixture,automaticPaymentHistoryV3Fixture as automaticFixture,dailyPaymentHistoryV3Fixture} from './helpers/payment-history-v3-fixture.mjs';
const key=n=>new PublicKey(new Uint8Array(32).fill(n)).toBase58(),source='s'.repeat(64),signature='t'.repeat(64),settled='u'.repeat(64);
const cluster='devnet';
for(const kind of ['referral','direct'])test(`${kind} persisted proof hints survive restart while native recovery rechecks candidates`,async()=>{
 const route={scope:'per-mint-v3',programId:key(5),initialAuthority:key(4)};
 const row={cluster,status:'finalized',mint:key(1),signature,collectionSignature:source,recipient:key(3),amount:'12',category:kind==='referral'?2:0,level:1,programId:key(5),balanceDeltaVerified:true};
 const plan={cluster,status:'allocated-not-funded',creatorDirected:{walletLamports:'12'},protocol:{referralLamports:['12','0','0']}};
 const state={launches:{[key(1)]:{cluster,onchainVerified:true,creatorWallet:key(3),pumpFeeRoute:route}},collections:{[source]:{cluster,signature:source,mint:key(1),programId:key(5),scope:'per-mint-v3',status:'collected',onchainVerified:true}},v3Settlements:{[source]:{cluster,status:'finalized',mint:key(1),collectionSignature:source,settlementSignature:settled,allocationPlan:plan,referralUpline:[key(3)]}},[kind==='referral'?'v3ReferralPayouts':'v3CreatorWalletPayout']:{[kind==='referral'?source+':1':source]:row}};
 const indexed=new Map();let transactions=0,proofs=0;
 const proof={...row,recipient:key(3),feePayer:key(4),feeLamports:5000,slot:100,withdrawal:key(6)};
 const store={read:async()=>structuredClone(state),readReceiptProofs:async keys=>keys.flatMap(key=>indexed.has(key)?[structuredClone(indexed.get(key))]:[]),writeReceiptProofs:async entries=>entries.forEach(entry=>indexed.set(entry.key,structuredClone(entry)))};
 const connection={getGenesisHash:async()=>'genesis',getTransaction:async()=>{transactions++;const signers=[...new Set([proof.feePayer,key(4)])];return {transaction:{message:{accountKeys:[...signers,key(5)],header:{numRequiredSignatures:signers.length},instructions:[{programIdIndex:signers.length,accounts:[signers.indexOf(key(4))]}]}}};}};
 const load=async params=>{proofs++;if(params.authority!==key(4))return null;return {...structuredClone(proof),amount:String(params.amount)};};
 const make=()=>createPaymentHistoryReader({store,cluster,rewardsStore:{read:async()=>({})},connectionFactory:()=>connection,officialGenesis:async()=>'genesis',loadReferralPayment:load,loadCreatorPayment:load});
 const first=await make()();assert.equal(first.verifiedPayouts.length,1);assert.equal(transactions,1);assert.equal(proofs,1);
 assert.deepEqual((await make()()).verifiedPayouts,first.verifiedPayouts);assert.equal(transactions,2);
 assert(indexed.size>0,'original proof hints remain retained');
 for(const field of ['recipient','amount','signature','category']){
  const entry=[...indexed.values()][0];entry.proof[field]=field==='category'?9:field==='amount'?'99':field==='signature'?'v'.repeat(64):key(7);
  const recovered=await make()();assert.deepEqual(recovered.verifiedPayouts,first.verifiedPayouts,field+' mismatch recovers');
 }
 assert.equal(transactions,6);assert.equal(proofs,6);
 const source2='w'.repeat(64),settled2='x'.repeat(64);
 const batch={withdrawalId:batchWithdrawalId(kind==='referral'?'referral-1':'creator-wallet',[settled,settled2]).toString('hex'),totalAmount:'32',sources:[{source,amount:'12'},{source:source2,amount:'20'}]};
 row.batch=batch;state.collections[source2]={...state.collections[source],signature:source2};
 state.v3Settlements[source2]={...state.v3Settlements[source],collectionSignature:source2,settlementSignature:settled2,
  allocationPlan:{...plan,creatorDirected:{walletLamports:'20'},protocol:{referralLamports:['20','0','0']}}};
 const bucket=state[kind==='referral'?'v3ReferralPayouts':'v3CreatorWalletPayout'];
 bucket[kind==='referral'?source2+':1':source2]={...row,collectionSignature:source2,amount:'20',batch};
 for(let attempt=0;attempt<3;attempt++){
  const batched=await make()();assert.equal(batched.verifiedPayouts.length,1);
  assert.equal(batched.verifiedPayouts[0].amountLamports,32,'receipt shows the complete verified transfer, once');
  assert.equal(batched.payoutCoverage.verifiedTotalLamports,'32');
  if(kind==='referral')assert.equal(batched.referralSummary.paidLamports,'32');
 }
 for(const entry of indexed.values())entry.proof.batchTotalAmount='99';
 assert.equal((await make()()).verifiedPayouts[0].amountLamports,32,'a corrupt cached batch total triggers fresh verification');
 proof.feePayer=row.recipient;indexed.clear();
 const walletPaid=await make()();assert.equal(walletPaid.verifiedPayouts.length,1,'wallet-paid receipt can have a net debit');
 assert.equal(walletPaid.verifiedPayouts[0].amountLamports,32);
 assert.equal(walletPaid.verifiedPayouts[0].actualReceivedLamports,32-5000,'transaction fee is charged once per actual receipt');
});
for(const [kind,domain,ledger] of [['creator','creator-wallet','v3CreatorWalletPayout'],['referral','referral-1','v3ReferralPayouts'],['operations','operations','v3OperationsPayout']]){
 if(kind!=='operations')test(`native ${kind} history preserves eleven-share recipient claims`,async()=>{
  const ids=[...'abcdefghijk'].map(c=>c.repeat(64)),settlements=[...'ABCDEFGHJKM'].map(c=>c.repeat(64));
  const batchId=batchWithdrawalId(domain,settlements),f=paymentHistoryV3Fixture(kind,{batchId});
  const {state}=f,collection=state.collections[source],settlement=state.v3Settlements[source];
  const batch={withdrawalId:batchId.toString('hex'),totalAmount:'12',sources:ids.map((id,i)=>({source:id,amount:i?'1':'2'}))};
  state.collections={};state.v3Settlements={};state[ledger]={};
  for(const [index,{source:id,amount}] of batch.sources.entries()){
   state.collections[id]={...collection,signature:id};
   const item=state.v3Settlements[id]={...structuredClone(settlement),collectionSignature:id,settlementSignature:settlements[index]};
   item.allocationPlan.creatorDirected.walletLamports=item.allocationPlan.protocol.referralLamports[0]=amount;
   state[ledger][kind==='referral'?id+':1':id]={...f.row,amount,collectionSignature:id,batch,batchTotalAmount:'12'};
  }
  const result=await createPaymentHistoryReader({...f.options,store:f.store})();
  assert.equal(result.status,'onchain-indexed');assert.equal(result.verifiedPayouts.length,1);
  assert.equal(result.payoutCoverage.verifiedTotalLamports,'12');
 });
 test(`native ${kind} batch joins every ledger share to its own finalized settlement before counting one transfer`,async()=>{
  const other='w'.repeat(64),otherSettlement='x'.repeat(64);
  const batchId=batchWithdrawalId(domain,[settled,otherSettlement]);
  const f=paymentHistoryV3Fixture(kind,{batchId}),state=f.state;
  const keyOf=s=>kind==='referral'?s+':1':s;
  const batch={withdrawalId:batchId.toString('hex'),totalAmount:'12',sources:[{source,amount:'5'},{source:other,amount:'7'}]};
  for(const {source:id,amount} of batch.sources){
   state.collections[id]={...state.collections[source],signature:id};
   const settlement=state.v3Settlements[id]={...structuredClone(state.v3Settlements[source]),collectionSignature:id,settlementSignature:id===source?settled:otherSettlement};
   const plan=settlement.allocationPlan;
   plan.creatorDirected.walletLamports=plan.protocol.operationsLamports=plan.protocol.referralLamports[0]=amount;
   state[ledger][keyOf(id)]={...f.row,collectionSignature:id,amount,batch,batchTotalAmount:'12'};
  }
  const read=async value=>createPaymentHistoryReader({...f.options,store:{read:async()=>structuredClone(value)}})();
  const ok=await read(state);
  assert.equal(ok.verifiedPayouts.length,1);assert.equal(ok.payoutCoverage.verifiedTotalLamports,'12');
  const extra=structuredClone(state);
  extra[ledger].orphan={...extra[ledger][keyOf(source)],recipient:key(8)};
  const partial=await read(extra);
  assert.equal(partial.status,'partial');assert.deepEqual(partial.verifiedPayouts,ok.verifiedPayouts);
  for(const mutate of [
   s=>delete s[ledger][keyOf(other)],
   s=>s[ledger][keyOf(other)].recipient=key(8),
   s=>s[ledger][keyOf(other)].batchTotalAmount='13',
   s=>s[ledger][keyOf(other)].batch.sources[1].source=source,
   s=>s[ledger][keyOf(other)].signature='z'.repeat(64),
   s=>s[ledger][keyOf(other)].beneficiary=7,
   s=>s[ledger][keyOf(other)].withdrawal=f.row.recipient,
   s=>s[ledger][keyOf(other)].slot=99,
   s=>s[ledger][keyOf(other)].blockTime=1800000001,
   s=>s.v3Settlements[other].programId=f.row.recipient,
   s=>s.v3Settlements[other].slot=101,
   s=>s.collections[other].router=f.row.recipient,
   s=>s.collections[other].slot=101,
   s=>s.v3Settlements[other].settlementSignature=settled,
   s=>s.v3Settlements[other].settlementSignature='y'.repeat(64),
   s=>s.v3Settlements[other].allocationPlan=structuredClone(s.v3Settlements[source].allocationPlan),
   s=>s.collections[other].cluster='mainnet-beta',
   ...(kind==='referral'?[s=>s.v3Settlements[other].referralUpline=[key(8)]]:[]),
  ]){
   const bad=structuredClone(state);mutate(bad);const result=await read(bad);
   assert.deepEqual(result.verifiedPayouts,[],String(mutate));assert.equal(result.status,'partial');
   if(kind==='referral')assert.equal(result.referralSummary.paidLamports,'0');
  }
 });
}
for(const [kind,domain,ledger,field] of [['daily','community','v3CommunityFunding','communityLamports'],['holder','holder-reward','v3HolderRewardFunding','holderLamports'],['x','creator-reward','v3CreatorRewardFunding','xLamports']]){
 test(`${kind} history joins a shared native funding withdrawal even when only one share has paid out`,async()=>{
  const other='w'.repeat(64),otherSettlement='x'.repeat(64),batchId=batchWithdrawalId(domain,[settled,otherSettlement]);
  const f=kind==='daily'?dailyPaymentHistoryV3Fixture({batchId,communityLamports:'7'}):automaticFixture(kind,{batchId,payoutAmount:'7'});
  const {state}=f;
  const batch={withdrawalId:batchId.toString('hex'),totalAmount:'12',sources:[{source,amount:'7'},{source:other,amount:'5'}]};
  for(const {source:id,amount} of batch.sources){
   state.collections[id]={...state.collections[source],signature:id};
   const settlement=state.v3Settlements[id]={...structuredClone(state.v3Settlements[source]),collectionSignature:id,settlementSignature:id===source?settled:otherSettlement};
   settlement.allocationPlan[kind==='daily'?'protocol':'creatorDirected'][field]=amount;
   state[ledger][id]={...f.row,collectionSignature:id,amount,batch,batchTotalAmount:'12'};
  }
  if(kind==='holder')f.ledger.rewardPools['v3:'+source].amount='7';
  if(kind==='x')state.v3XClaims[source].amountLamports='7';
  const read=()=>createPaymentHistoryReader({...f.options,store:f.store})();
  const ok=await read();assert.equal(ok.verifiedPayouts.length,1);
  assert.equal(ok.verifiedPayouts[0].amountLamports,Number(f.payment.amount));
  state[ledger][other].withdrawal=key(8);
  assert.equal((await read()).status,'partial');
  delete state[ledger][other].withdrawal;
  state.v3Settlements[other].slot=101;
  assert.equal((await read()).status,'partial');
  delete state.v3Settlements[other].slot;
  delete state[ledger][other];
  const missing=await read();assert.equal(missing.status,'partial');assert.deepEqual(missing.verifiedPayouts,[]);
 });
}
test('a native X-only withdrawal cannot also fund a holder schedule',async()=>{
 const h=automaticFixture('holder'),x=automaticFixture('x');
 delete h.state.v3HolderRewardFunding;
 h.state.v3CreatorRewardFunding=x.state.v3CreatorRewardFunding;
 h.state.v3Settlements[h.source].allocationPlan.creatorDirected.xLamports='12';
 h.connection.getTransaction=async signature=>signature===h.payment.signature?h.tx:signature===x.row.signature?x.transaction:null;
 for(const [name,account] of x.accounts)if(!h.accounts.has(name))h.accounts.set(name,account);
 const result=await createPaymentHistoryReader({...h.options,store:h.store})();
 assert.deepEqual(result.verifiedPayouts,[]);assert.equal(result.status,'partial');
});
for(const kind of ['holder','x'])test(`${kind} history excludes a native payout that precedes its funding withdrawal`,async()=>{
 const f=automaticFixture(kind);f.transaction.slot=f.tx.slot+1;
 const result=await createPaymentHistoryReader({...f.options,store:f.store})();
 assert.deepEqual(result.verifiedPayouts,[]);assert.equal(result.status,'partial');
});
test('Daily history requires native community funding and its own allocation even when the payout is genuine',async()=>{
 for(const mutate of [
  f=>f.connection.getTransaction=async id=>id===f.payment.signature?f.tx:null,
  f=>f.accounts.delete(String(f.built.withdrawal)),
  f=>f.transaction.meta.postBalances[f.transaction.transaction.message.accountKeys.map(String).indexOf(f.row.recipient)]++,
  f=>f.state.v3Settlements[f.source].allocationPlan.protocol.communityLamports='13',
  f=>f.row.collectionSignature='z'.repeat(64),
  f=>f.transaction.slot=f.tx.slot+1,
 ]){
  const f=dailyPaymentHistoryV3Fixture();mutate(f);
  const result=await createPaymentHistoryReader({...f.options,store:f.store})();
  assert.deepEqual(result.verifiedPayouts,[],String(mutate));
  assert.equal(result.dailyBonusSummary.paidLamports,'0');assert.equal(result.status,'partial');
 }
});
test('malformed, missing and unsafe full-transfer batch amounts remain unavailable',()=>{
 const row={amount:'12',collectionSignature:source,batch:{withdrawalId:'a'.repeat(64),totalAmount:'32',sources:[{source,amount:'12'},{source:'w'.repeat(64),amount:'20'}]}};
 assert.equal(paymentReceiptLamports(row,{amount:'12',batchTotalAmount:'32'}),32);
 assert.equal(paymentReceiptLamports(row,{amount:'12'}),null);
 assert.equal(paymentReceiptLamports(row,{amount:'12',batchTotalAmount:'99'}),null);
 const bad=structuredClone(row);bad.batch.totalAmount='33';assert.equal(paymentReceiptLamports(bad,{amount:'12',batchTotalAmount:'33'}),null);
 const duplicate=structuredClone(row);duplicate.batch.sources[1].source=source;
 assert.equal(paymentReceiptLamports(duplicate,{amount:'12',batchTotalAmount:'32'}),null);
 const huge=String(BigInt(Number.MAX_SAFE_INTEGER)+1n);bad.batch.totalAmount=huge;bad.batch.sources[1].amount=String(BigInt(huge)-12n);
 assert.equal(paymentReceiptLamports(bad,{amount:'12',batchTotalAmount:huge}),null);
});

test('startup and a stale payment response both join late proof publications',{timeout:3000},async t=>{
 t.mock.timers.enable({apis:['Date']});
 const f=paymentHistoryV3Fixture();
 const persisted=new Map();
 let closed=false,rpc,writing,commit;
 const store=ownProcessStore({
   read:async()=>structuredClone(f.state),
   readReceiptProofs:async keys=>keys.flatMap(key=>persisted.has(key)?[persisted.get(key)]:[]),
   async writeReceiptProofs(entries){writing.resolve();await commit.promise;assert.equal(closed,false);for(const e of entries)persisted.set(e.key,e);},
   async close(){closed=true;},
 });
 const read=createPaymentHistoryReader({...f.options,store,
   connectionFactory:()=>({...f.connection,getTransaction:()=>rpc.promise})});
 const holdsPublication=async (record,begin,group)=>{
   f.row.signature=record.signature;
   rpc=Promise.withResolvers();writing=Promise.withResolvers();commit=Promise.withResolvers();
   const response=begin();
   let drained=false;
   const retirement=processLifecycle.drain(group).then(()=>{drained=true;});
   try{
     await new Promise(setImmediate);
     assert.equal(drained,false);
     rpc.resolve({...f.transaction,transaction:{...f.transaction.transaction,signatures:[record.signature]}});
     await writing.promise;
     assert.equal(drained,false);
   }finally{rpc.resolve(null);commit.resolve();}
   await retirement;
   return response;
 };
 const first=await holdsPublication({signature},read,'operation');
 assert.equal(first.verifiedPayouts[0].signature,signature);
 t.mock.timers.tick(31_000);
 const next='q'.repeat(64);
 const stale=await holdsPublication({signature:next},
   ()=>processLifecycle.runRoot({group:'http',name:'stale-payment-request'},async()=>{
     const result=await read();
     assert.equal(result,first);
     return result;
   }),'http');
 assert.equal(stale,first);
 await store.close();
 assert.equal((await read()).verifiedPayouts[0].signature,next);
 assert.equal(persisted.size,2);
});

test('payment rebuild joins a deferred state sibling after a fail-fast ledger refusal',{timeout:3000},async()=>{
 const deferred=Promise.withResolvers();
 let read=false;
 const store=ownProcessStore({async read(){await deferred.promise;read=true;return {};}});
 const history=createPaymentHistoryReader({cluster,store,rewardsStore:{async read(){throw Error('Ledger refused');}}});
 const response=processLifecycle.runRoot({group:'http',name:'payment-history-request'},
   ()=>history().catch(error=>error.message));
 assert.equal(await response,'Ledger refused');
 let drained=false;
 const retirement=processLifecycle.drain('http').then(()=>{drained=true;});
 try{
   await new Promise(setImmediate);
   assert.equal(drained,false);
 }finally{deferred.resolve();}
 await retirement;
 assert.equal(read,true);
});

for(const agency of [false,true])for(const kind of ['creator','operations','referral'])test(`history verifies current ${agency?'agency':'protected'} V3 ${kind} instructions and accounts without a mode flag`,async()=>{
 const f=paymentHistoryV3Fixture(kind,{agency});
 const result=await createPaymentHistoryReader({...f.options,store:f.store})();
 assert.equal(result.verifiedPayouts.length,1);
 assert.equal(result.verifiedPayouts[0].source,{creator:'v3-creator-wallet',operations:'v3-operations',referral:'v3-referral'}[kind]);
 assert.equal(result.verifiedPayouts[0].amountLamports,12);
 assert.equal(result.payoutCoverage.verifiedTotalLamports,'12');
 assert.equal(result.status,'onchain-indexed');
});

test('old payout evidence and unbacked automatic schedules cannot enter current payment history',async()=>{
 const f=paymentHistoryV3Fixture();
 f.state.v3CreatorWalletPayout={};
 const old={cluster,status:'paid',signature,from:key(1),to:key(2),amountLamports:12,source:'solana-keeper-referral-claim'};
 f.state.payouts={[signature]:old};
 const original=structuredClone(f.state);let evidenceCalls=0,rpcCalls=0;
 const result=await createPaymentHistoryReader({...f.options,store:f.store,
  readEvidence:async()=>{evidenceCalls++;return {cluster,commitment:'finalized',status:'onchain-indexed',verifiedPayouts:[{...old,slot:100,actualReceivedLamports:12,feeLamports:0,feePayer:key(1)}]};},
  rewardsStore:{read:async()=>({schedules:{old:{cluster,kind:'creator',asset:'SOL',mint:key(1),payments:{[key(2)]:{cluster,status:'paid',amount:'12',signature,finalized:true,balanceDeltaVerified:true}}}}})},
  connectionFactory:()=>{rpcCalls++;throw Error('Old history must not trigger RPC.');}})();
 assert.deepEqual(result.verifiedPayouts,[]);
 assert.equal(result.payoutCoverage.recorded,0);
 assert.equal(evidenceCalls,0);assert.equal(rpcCalls,0);
 assert.deepEqual(f.state,original,'historical originals remain unchanged');
});

for(const mutation of ['route','collection','withdrawal-owner','withdrawal-amount','allocation'])test(`V3 history refuses mismatched ${mutation} evidence`,async()=>{
 const f=paymentHistoryV3Fixture();
 if(mutation==='route')f.state.launches[key(1)].pumpFeeRoute.scope='per-mint-v2';
 if(mutation==='collection')f.state.collections[f.source].scope='per-mint-v2';
 if(mutation==='withdrawal-owner')f.accounts.get(String(f.built.withdrawal)).owner=new PublicKey(key(8));
 if(mutation==='withdrawal-amount')f.accounts.get(String(f.built.withdrawal)).data.writeBigUInt64LE(13n,105);
 if(mutation==='allocation')f.state.v3Settlements[f.source].allocationPlan.creatorDirected.walletLamports=null;
 const result=await createPaymentHistoryReader({...f.options,store:f.store})();
 assert.deepEqual(result.verifiedPayouts,[]);assert.equal(result.status,'partial');assert.equal(result.unavailablePayouts,1);
 assert.equal(result.payoutCoverage.status,'partial');
});

for(const kind of ['holder','x']) {
 test(`current V3 ${kind} source remains in automatic payment history`,async()=>{
  const f=automaticFixture(kind),result=await createPaymentHistoryReader({...f.options,store:f.store})();
  assert.equal(result.verifiedPayouts.length,1);assert.equal(result.verifiedPayouts[0].source,`automatic-${kind}`);
  assert.equal(result.verifiedPayouts[0].amountLamports,12);assert.equal(result.payoutCoverage.verifiedTotalLamports,'12');
  if(kind==='x')assert.equal(result.verifiedPayouts[0].xHandle,'@current');
 });
 for(const mutation of ['old-launch','old-collection','missing-settlement','wrong-funding-mint','unknown-allocation','wrong-router','wrong-launch-creator','wrong-collection-router','wrong-funding-destination','missing-native-instruction','missing-native-account','missing-payment-account','wrong-cycle-owner','wrong-payment-owner','wrong-source-withdrawal-owner'])test(`${kind} automatic history excludes ${mutation} despite V3-shaped labels`,async()=>{
  const f=automaticFixture(kind);
  if(mutation==='old-launch')f.state.launches[key(1)].pumpFeeRoute.scope='per-mint-v2';
  if(mutation==='old-collection')f.state.collections[f.source].scope='per-mint-v2';
  if(mutation==='missing-settlement')delete f.state.v3Settlements[f.source];
  if(mutation==='wrong-funding-mint')f.state[kind==='holder'?'v3HolderRewardFunding':'v3CreatorRewardFunding'][f.source].mint=key(9);
  if(mutation==='unknown-allocation')f.state.v3Settlements[f.source].allocationPlan.creatorDirected[kind==='holder'?'holderLamports':'xLamports']=null;
  if(mutation==='wrong-router')f.state.launches[key(1)].pumpFeeRoute.router=key(9);
  if(mutation==='wrong-launch-creator')f.state.launches[key(1)].creator=key(9);
  if(mutation==='wrong-collection-router')f.state.collections[f.source].router=key(9);
  if(mutation==='wrong-funding-destination')f.state[kind==='holder'?'v3HolderRewardFunding':'v3CreatorRewardFunding'][f.source].recipient=key(9);
  if(mutation==='missing-native-instruction')f.connection.getTransaction=async()=>({slot:100,meta:{err:null,fee:0,preBalances:[100,0],postBalances:[100,12]},transaction:{signatures:[signature],message:{accountKeys:[key(4),key(2)],instructions:[]}}});
  if(mutation==='missing-native-account')f.connection.getAccountInfo=async()=>null;
  if(mutation==='missing-payment-account')f.accounts.delete(f.payment.payment);
  if(mutation==='wrong-cycle-owner')f.accounts.get(String(f.addresses.cycle)).owner=new PublicKey(key(9));
  if(mutation==='wrong-payment-owner')f.accounts.get(f.payment.payment).owner=new PublicKey(key(9));
  if(mutation==='wrong-source-withdrawal-owner')f.accounts.get(String(f.built.withdrawal)).owner=new PublicKey(key(9));
  const result=await createPaymentHistoryReader({...f.options,store:f.store})();
  assert.deepEqual(result.verifiedPayouts,[]);
  if(mutation!=='old-launch'){
   assert.equal(result.status,'partial');assert.equal(result.unavailablePayouts,1);
   assert.equal(result.payoutCoverage.status,'partial');
  }
 });
}

test('product facts come only from retained history results and cannot be changed through public JSON',async()=>{
 assert.equal(typeof paymentHistoryModule.requireV3PaymentHistory,'function');
 const f=paymentHistoryV3Fixture(),result=await createPaymentHistoryReader({...f.options,store:f.store})();
 const read=paymentHistoryModule.requireV3PaymentHistory;
 assert.equal(read(result,{cluster}).verifiedPayouts[0].amountLamports,12);
 assert.equal(read(structuredClone(result),{cluster}),null);
 assert.equal(read(result,{cluster:'mainnet-beta'}),null);
 result.verifiedPayouts[0].amountLamports=999;result.payoutCoverage.verifiedTotalLamports='999';
 assert.equal(read(result,{cluster}).verifiedPayouts[0].amountLamports,12);
 const facts=read(result,{cluster});facts.verifiedPayouts[0].amountLamports=777;
 assert.equal(read(result,{cluster}).verifiedPayouts[0].amountLamports,12);
});

for(const kind of ['holder','x'])for(const mode of ['bitmap','reclaimed','recovered-signature'])test(`native ${kind} history retains ${mode} receipts`,async()=>{
 const f=automaticFixture(kind,{bitmap:mode==='bitmap',reclaimed:mode==='reclaimed'});
 if(mode==='recovered-signature')delete f.payment.signature;
 const result=await createPaymentHistoryReader({...f.options,store:f.store})();
 assert.equal(result.status,'onchain-indexed');assert.equal(result.verifiedPayouts.length,1);
 assert.equal(result.verifiedPayouts[0].signature,signature);assert.equal(result.verifiedPayouts[0].nativePaymentVerified,true);
 assert.equal(result.payoutCoverage.status,'verified');assert.equal(result.payoutCoverage.verifiedTotalLamports,'12');
});

test('wallet-paid native X history proves its signed original, user network fee and separate authority rent',async t=>{
 t.mock.method(globalThis,'fetch',async()=>assert.fail('No external activity.'));
 const f=automaticFixture('x',{walletPaid:true});
 f.connection.sendTransaction=async()=>assert.fail('A history reader must never send.');
 const result=await createPaymentHistoryReader({...f.options,store:f.store})();
 assert.equal(result.status,'onchain-indexed');assert.equal(result.verifiedPayouts.length,1);
 const proof=result.verifiedPayouts[0];assert.equal(proof.signature,f.payment.signature);
 assert.equal(proof.feePayer,f.recipient);assert.equal(proof.feeLamports,10000);
 assert.equal(proof.amountLamports,12);assert.equal(proof.actualReceivedLamports,12-10000);
 assert.equal(proof.recipientRentLamports,0,'account rent is paid by the authority');
});

test('a durable JSON cache cannot manufacture a native automatic proof when RPC evidence is missing',async()=>{
 const f=automaticFixture('holder');
 f.connection.getTransaction=async()=>null;
 f.store.readReceiptProofs=async keys=>keys.map(cacheKey=>({key:cacheKey,scope:'payment-proof-v1',kind:'automatic',cluster,commitment:'finalized',verifiedAt:new Date().toISOString(),
  proof:{signature,source:'automatic-holder',to:key(2),mint:key(1),amountLamports:12,actualReceivedLamports:12,feePayer:key(4),feeLamports:5000,slot:101,
   paymentAccount:f.payment.payment,nativePaymentVerified:true}}));
 const result=await createPaymentHistoryReader({...f.options,store:f.store})();
 assert.deepEqual(result.verifiedPayouts,[]);assert.equal(result.status,'partial');
});

test('a genuine native holder receipt cannot attribute more than its proved source funding',async()=>{
 const f=automaticFixture('holder',{payoutAmount:'13'});
 const result=await createPaymentHistoryReader({...f.options,store:f.store})();
 assert.deepEqual(result.verifiedPayouts,[]);assert.equal(result.status,'partial');
});

test('wallet-paid X recovery reconstructs the exact retained context from current finalized program bytes',async()=>{
 const f=automaticFixture('x',{walletPaid:true});
 delete f.state.launches[f.schedule.mint].pumpFeeRoute.programDataSha256;
 const result=await createPaymentHistoryReader({...f.options,store:f.store})();
 assert.equal(result.verifiedPayouts.length,1);assert.equal(result.verifiedPayouts[0].signature,f.payment.signature);
});

test('a native X batch retains each collection funding proof and counts one recipient receipt',async()=>{
 const f=automaticFixture('x',{payoutAmount:'24'}),other=paymentHistoryV3Fixture('x',{
  sourceSignature:'w'.repeat(64),settlementSignature:'x'.repeat(64),fundingSignature:'y'.repeat(64)});
 for(const bucket of ['collections','v3Settlements','v3CreatorRewardFunding'])Object.assign(f.state[bucket],other.state[bucket]);
 f.accounts.set(String(other.built.withdrawal),other.accounts.get(String(other.built.withdrawal)));
 const policy=f.accounts.get(String(f.built.policy.address)).data;policy.writeBigUInt64LE(24n,192);policy.writeBigUInt64LE(24n,357);
 const batchId=xBatchId([f.source,other.source]);
 f.state.v3XClaims[f.source].batchId=batchId;
 f.state.v3XClaims[other.source]={...f.state.v3XClaims[f.source],collectionSignature:other.source,fundingSignature:other.row.signature};
 f.schedule.sourceId=batchId;f.schedule.id='direct:x:'+batchId;
 f.schedule.batch={sources:[{source:f.source,amount:'12',fundingSignature:f.row.signature},{source:other.source,amount:'12',fundingSignature:other.row.signature}]};
 f.ledger.schedules={[f.schedule.id]:f.schedule};
 const prior=f.connection.getTransaction;f.connection.getTransaction=async sig=>sig===other.row.signature?other.transaction:prior(sig);
 const result=await createPaymentHistoryReader({...f.options,store:f.store})();
 assert.equal(result.status,'onchain-indexed');assert.equal(result.verifiedPayouts.length,1);
 assert.equal(result.verifiedPayouts[0].amountLamports,24);assert.equal(result.payoutCoverage.verifiedTotalLamports,'24');
});

test('an operator handoff preserves previously finalized native reward receipts in their original vault',async()=>{
 const f=automaticFixture('holder'),global=f.accounts.get(String(deriveFeeRouter(key(5)).address));
 new PublicKey(key(9)).toBuffer().copy(global.data,41);
 const result=await createPaymentHistoryReader({...f.options,store:f.store})();
 assert.equal(result.verifiedPayouts.length,1);assert.equal(result.verifiedPayouts[0].signature,signature);
});

for(const kind of ['creator','operations','referral','daily'])test(`branded ${kind} history refuses forged durable JSON without native RPC evidence`,async()=>{
 const f=kind==='daily'?dailyPaymentHistoryV3Fixture():paymentHistoryV3Fixture(kind);
 const domain=kind==='daily'?'daily':kind==='referral'?'referral':'direct';
 let rpc=0;
 f.connection.getTransaction=async()=>{rpc++;return null;};
 const proof=kind==='daily'?{signature:f.payment.signature,source:'daily-bonus',to:f.recipient,mint:f.schedule.mint,
  amountLamports:Number(f.payment.amount),actualReceivedLamports:Number(f.payment.amount),feePayer:key(4),feeLamports:5000,slot:101,paymentAccount:f.payment.payment}
  :{...f.row,withdrawal:String(f.built.withdrawal),feePayer:key(4),feeLamports:5000,slot:100};
 f.store.readReceiptProofs=async keys=>keys.map(cacheKey=>({key:cacheKey,scope:'payment-proof-v1',kind:domain,cluster,commitment:'finalized',verifiedAt:new Date().toISOString(),proof:structuredClone(proof)}));
 const result=await createPaymentHistoryReader({...f.options,store:f.store})();
 assert.deepEqual(result.verifiedPayouts,[]);assert.equal(result.status,'partial');assert.equal(result.unavailablePayouts,1);
 assert.equal(result.payoutCoverage.status,'partial');assert.equal(rpc,1,'cold history must attempt real native verification');
 assert.deepEqual(paymentHistoryModule.requireV3PaymentHistory(result,{cluster}).verifiedPayouts,[]);
});

for(const kind of ['creator','operations','referral','daily'])test(`cold ${kind} history reproves native originals after restart and preserves operator-handoff history`,async()=>{
 const f=kind==='daily'?dailyPaymentHistoryV3Fixture():paymentHistoryV3Fixture(kind);
 let transactions=0,accounts=0,writes=0;const hints=new Map();
 const originalTx=f.connection.getTransaction,originalAccount=f.connection.getAccountInfo;
 f.connection.getTransaction=async(...args)=>{transactions++;return originalTx(...args);};
 f.connection.getAccountInfo=async(...args)=>{accounts++;return originalAccount(...args);};
 f.store.readReceiptProofs=async keys=>keys.flatMap(key=>hints.has(key)?[structuredClone(hints.get(key))]:[]);
 f.store.writeReceiptProofs=async entries=>{writes++;for(const entry of entries)hints.set(entry.key,structuredClone(entry));};
 const read=()=>createPaymentHistoryReader({...f.options,store:f.store})();
 const before=structuredClone(f.state),first=await read();assert.equal(first.verifiedPayouts.length,1);
 const firstTransactions=transactions,firstAccounts=accounts;
 assert(firstTransactions>0&&firstAccounts>0);assert(hints.size>0,'native proof hints remain persisted');
 for(const entry of hints.values())entry.proof.slot=1;
 const restarted=await read();assert.deepEqual(restarted.verifiedPayouts,first.verifiedPayouts);
 assert(transactions>firstTransactions&&accounts>firstAccounts,'a new reader must reprove native transaction and account evidence');
 const global=f.accounts.get(String(deriveFeeRouter(key(5)).address));
 if(global)new PublicKey(key(9)).toBuffer().copy(global.data,41);
 assert.deepEqual((await read()).verifiedPayouts,first.verifiedPayouts,'historical original signer survives current operator handoff');
 assert.deepEqual(f.state,before,'proof re-admission must not rewrite financial originals');assert(writes>=3);
 const keptHints=structuredClone([...hints.entries()]);f.connection.getTransaction=async()=>null;
 const missing=await read();assert.deepEqual(missing.verifiedPayouts,[]);assert.equal(missing.status,'partial');
 assert.equal(missing.payoutCoverage.status,'partial');assert.deepEqual([...hints.entries()],keptHints,'unavailable RPC cannot rewrite retained proof hints');
});
