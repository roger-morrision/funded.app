import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaymentHistoryReader} from '../server/payment-history.mjs';
import {PublicKey} from '@solana/web3.js';
import {paymentReceiptLamports} from '../server/v3-batch-funding.mjs';
import {processLifecycle} from '../server/process-lifecycle.mjs';
import {ownProcessStore} from '../server/process-store-ownership.mjs';
const key=n=>new PublicKey(new Uint8Array(32).fill(n)).toBase58(),source='s'.repeat(64),signature='t'.repeat(64),settled='u'.repeat(64);
const cluster='devnet';
for(const kind of ['referral','direct'])test(`${kind} persisted proofs survive restart and mismatched candidates recover through RPC`,async()=>{
 const route={scope:'per-mint-v3',programId:key(5),initialAuthority:key(4)};
 const row={cluster,status:'finalized',mint:key(1),signature,collectionSignature:source,recipient:key(3),amount:'12',category:kind==='referral'?2:0,level:1,programId:key(5),balanceDeltaVerified:true};
 const plan={cluster,status:'allocated-not-funded',creatorDirected:{walletLamports:'12'},protocol:{referralLamports:['12','0','0']}};
 const state={launches:{[key(1)]:{cluster,onchainVerified:true,creatorWallet:key(3),pumpFeeRoute:route}},collections:{[source]:{cluster,signature:source,mint:key(1),programId:key(5),scope:'per-mint-v3',status:'collected',onchainVerified:true}},v3Settlements:{[source]:{cluster,status:'finalized',mint:key(1),collectionSignature:source,settlementSignature:settled,allocationPlan:plan,referralUpline:[key(3)]}},[kind==='referral'?'v3ReferralPayouts':'v3CreatorWalletPayout']:{[kind==='referral'?source+':1':source]:row}};
 const indexed=new Map();let transactions=0,proofs=0;
 const proof={...row,recipient:key(3),feePayer:key(4),feeLamports:5000,slot:100,withdrawal:key(6)};
 const store={read:async()=>structuredClone(state),readReceiptProofs:async keys=>keys.flatMap(key=>indexed.has(key)?[structuredClone(indexed.get(key))]:[]),writeReceiptProofs:async entries=>entries.forEach(entry=>indexed.set(entry.key,structuredClone(entry)))};
 const connection={getGenesisHash:async()=>'genesis',getTransaction:async()=>{transactions++;const signers=[...new Set([proof.feePayer,key(4)])];return {transaction:{message:{accountKeys:[...signers,key(5)],header:{numRequiredSignatures:signers.length},instructions:[{programIdIndex:signers.length,accounts:[signers.indexOf(key(4))]}]}}};}};
 const load=async params=>{proofs++;if(params.authority!==key(4))return null;return {...structuredClone(proof),amount:String(params.amount)};};
 const make=()=>createPaymentHistoryReader({store,cluster,v3Only:true,rewardsStore:{read:async()=>({})},readEvidence:async()=>({}),connectionFactory:()=>connection,officialGenesis:async()=>'genesis',loadReferralPayment:load,loadCreatorPayment:load});
 const first=await make()();assert.equal(first.verifiedPayouts.length,1);assert.equal(transactions,1);assert.equal(proofs,1);
 assert.deepEqual((await make()()).verifiedPayouts,first.verifiedPayouts);assert.equal(transactions,1);
 for(const field of ['recipient','amount','signature','category']){
  const entry=[...indexed.values()][0];entry.proof[field]=field==='category'?9:field==='amount'?'99':field==='signature'?'v'.repeat(64):key(7);
  const recovered=await make()();assert.deepEqual(recovered.verifiedPayouts,first.verifiedPayouts,field+' mismatch recovers');
 }
 assert.equal(transactions,5);assert.equal(proofs,5);
 const source2='w'.repeat(64),settled2='x'.repeat(64);
 const batch={withdrawalId:'a'.repeat(64),totalAmount:'32',sources:[{source,amount:'12'},{source:source2,amount:'20'}]};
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
test('malformed, missing and unsafe full-transfer batch amounts remain unavailable',()=>{
 const row={amount:'12',collectionSignature:source,batch:{withdrawalId:'a'.repeat(64),totalAmount:'32',sources:[{source,amount:'12'},{source:'w'.repeat(64),amount:'20'}]}};
 assert.equal(paymentReceiptLamports(row,{amount:'12',batchTotalAmount:'32'}),32);
 assert.equal(paymentReceiptLamports(row,{amount:'12'}),null);
 assert.equal(paymentReceiptLamports(row,{amount:'12',batchTotalAmount:'99'}),null);
 const bad=structuredClone(row);bad.batch.totalAmount='33';assert.equal(paymentReceiptLamports(bad,{amount:'12',batchTotalAmount:'33'}),null);
 const huge=String(BigInt(Number.MAX_SAFE_INTEGER)+1n);bad.batch.totalAmount=huge;bad.batch.sources[1].amount=String(BigInt(huge)-12n);
 assert.equal(paymentReceiptLamports(bad,{amount:'12',batchTotalAmount:huge}),null);
});

test('startup and a stale payment response both join late proof publications',{timeout:3000},async t=>{
 t.mock.timers.enable({apis:['Date']});
 let records={};
 const persisted=new Map();
 let closed=false,rpc,writing,commit;
 const store=ownProcessStore({
   read:async()=>({payouts:records}),
   readReceiptProofs:async keys=>keys.flatMap(key=>persisted.has(key)?[persisted.get(key)]:[]),
   async writeReceiptProofs(entries){writing.resolve();await commit.promise;assert.equal(closed,false);for(const e of entries)persisted.set(e.key,e);},
   async close(){closed=true;},
 });
 const makePayout=signature=>({cluster,status:'paid',signature,from:key(1),to:key(2),amountLamports:12,source:'solana-keeper-referral-claim'});
 const read=createPaymentHistoryReader({store,cluster,rewardsStore:{read:async()=>({})},
   readEvidence:async()=>({}),connectionFactory:()=>({getGenesisHash:async()=>'genesis',getTransaction:()=>rpc.promise}),
   officialGenesis:async()=>'genesis'});
 const holdsPublication=async (record,begin,group)=>{
   records={[record.signature]:record};
   rpc=Promise.withResolvers();writing=Promise.withResolvers();commit=Promise.withResolvers();
   const response=begin();
   let drained=false;
   const retirement=processLifecycle.drain(group).then(()=>{drained=true;});
   try{
     await new Promise(setImmediate);
     assert.equal(drained,false);
     rpc.resolve({slot:9,meta:{err:null,preBalances:[13,0],postBalances:[1,12],fee:0},
       transaction:{signatures:[record.signature],message:{accountKeys:[record.from,record.to]}}});
     await writing.promise;
     assert.equal(drained,false);
   }finally{rpc.resolve(null);commit.resolve();}
   await retirement;
   return response;
 };
 const first=await holdsPublication(makePayout(signature),read,'operation');
 assert.equal(first.verifiedPayouts[0].signature,signature);
 t.mock.timers.tick(31_000);
 const next='q'.repeat(64);
 const stale=await holdsPublication(makePayout(next),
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

test('payment rebuild joins a deferred evidence sibling after a fail-fast ledger refusal',{timeout:3000},async()=>{
 const deferred=Promise.withResolvers();
 let read=false;
 const store=ownProcessStore({async read(){read=true;return {};}});
 const history=createPaymentHistoryReader({cluster,store,rewardsStore:{async read(){throw Error('Ledger refused');}},
   async readEvidence(){await deferred.promise;await store.read();return {};}});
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
