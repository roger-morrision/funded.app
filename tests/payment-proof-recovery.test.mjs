import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaymentHistoryReader} from '../server/payment-history.mjs';
import {PublicKey} from '@solana/web3.js';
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
 const connection={getGenesisHash:async()=>'genesis',getTransaction:async()=>{transactions++;return {transaction:{message:{accountKeys:[key(4)]}}};}};
 const make=()=>createPaymentHistoryReader({store,cluster,v3Only:true,rewardsStore:{read:async()=>({})},readEvidence:async()=>({}),connectionFactory:()=>connection,officialGenesis:async()=>'genesis',loadReferralPayment:async()=>{proofs++;return structuredClone(proof);},loadCreatorPayment:async()=>{proofs++;return structuredClone(proof);}});
 const first=await make()();assert.equal(first.verifiedPayouts.length,1);assert.equal(transactions,1);assert.equal(proofs,1);
 assert.deepEqual((await make()()).verifiedPayouts,first.verifiedPayouts);assert.equal(transactions,1);
 for(const field of ['recipient','amount','signature','category']){
  const entry=[...indexed.values()][0];entry.proof[field]=field==='category'?9:field==='amount'?'99':field==='signature'?'v'.repeat(64):key(7);
  const recovered=await make()();assert.deepEqual(recovered.verifiedPayouts,first.verifiedPayouts,field+' mismatch recovers');
 }
 assert.equal(transactions,5);assert.equal(proofs,5);
});
