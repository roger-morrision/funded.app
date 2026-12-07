import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaymentProofCache} from '../server/payment-proof-cache.mjs';
const proof = {signature:'s'.repeat(88),slot:10,source:'daily-bonus',to:'1'.repeat(32),amountLamports:12,actualReceivedLamports:12,feePayer:'2'.repeat(32),feeLamports:5000};
function fixture(){const rows=new Map();return {rows,store:{readReceiptProofs:async keys=>keys.flatMap(key=>rows.has(key)?[structuredClone(rows.get(key))]:[]),writeReceiptProofs:async entries=>entries.forEach(entry=>rows.set(entry.key,structuredClone(entry)))}};}
test('a finalized payment proof survives a new cache instance and is isolated by input, kind and network',async()=>{
 const {store}=fixture();const make=(kind='daily',cluster='devnet')=>createPaymentProofCache({store,kind,cluster});
 await make().set('exact frozen inputs',proof);
 assert.deepEqual(await make().get('exact frozen inputs'),proof);
 assert.equal(await make().get('changed amount'),undefined);
 assert.equal(await make('automatic').get('exact frozen inputs'),undefined);
 assert.equal(await make('daily','mainnet-beta').get('exact frozen inputs'),undefined);
});
test('corrupt, wrong-network and non-finalized index rows never establish payment evidence',async()=>{
 for(const mutate of [row=>row.cluster='mainnet-beta',row=>row.commitment='confirmed',row=>row.proof.slot=0,row=>row.proof.amountLamports=-1,row=>row.key='wrong',row=>delete row.proof.actualReceivedLamports,row=>row.proof.actualReceivedLamports=999]){
  const {store,rows}=fixture();await createPaymentProofCache({store,kind:'daily',cluster:'devnet'}).set('inputs',proof);
  mutate([...rows.values()][0]);
  assert.equal(await createPaymentProofCache({store,kind:'daily',cluster:'devnet'}).get('inputs'),undefined);
 }
});
test('index failures preserve freshly verified memory proofs and permit RPC fallback on a cache miss',async()=>{
 const store={readReceiptProofs:async()=>{throw Error('offline');},writeReceiptProofs:async()=>{throw Error('offline');}};
 const cache=createPaymentProofCache({store,kind:'daily',cluster:'devnet'});
 assert.equal(await cache.get('missing'),undefined);await cache.set('verified',proof);assert.deepEqual(await cache.get('verified'),proof);
});
test('candidate mismatch is a cache miss and legitimate fee-payer net debits remain valid',async()=>{
 const {store}=fixture();const make=()=>createPaymentProofCache({store,kind:'daily',cluster:'devnet'});
 const debit={...proof,feePayer:proof.to,recipientRentLamports:20,actualReceivedLamports:12-5000-20};
 await make().set('inputs',debit);assert.deepEqual(await make().get('inputs'),debit);
 assert.equal(await make().get('inputs',row=>row.to==='3'.repeat(32)),undefined);
});
