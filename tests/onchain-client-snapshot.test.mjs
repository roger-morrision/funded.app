import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {readSharedCoinSnapshot} from '../src/features/coin/shared-snapshot.js';
import {createCoinLoadingController} from '../src/app/controllers/coin-loading.js';
const mint='11111111111111111111111111111111';
test('coin display consumes the shared finalized snapshot and restores the token owner key',async()=>{
  const snapshot=await readSharedCoinSnapshot({mint,cluster:'devnet',PublicKey,apiRequest:async()=>({available:true,data:{mint,cluster:'devnet',slot:42,freshness:{commitment:'finalized'},mintInfo:{value:{owner:mint,data:{}}}}}),readDirect:()=>{throw Error('unexpected RPC');}});
  assert.equal(snapshot.slot,42);assert.equal(snapshot.mintInfo.value.owner.toBase58(),mint);
});
test('coin display falls back to its direct reader on unavailable or cross-network snapshots',async()=>{
  for(const response of [{available:false},{available:true,data:{mint,cluster:'mainnet-beta'}}]){
    const snapshot=await readSharedCoinSnapshot({mint,cluster:'devnet',PublicKey,apiRequest:async()=>response,readDirect:async()=>({slot:99})});
    assert.equal(snapshot.slot,99);
  }
});
test('an indexed external token ignores direct onchain price updates and retains its liquidity source',async t=>{
  const original=globalThis.addEventListener;let update,reads=0;
  globalThis.addEventListener=(_name,callback)=>{update=callback;};t.after(()=>{globalThis.addEventListener=original;});
  createCoinLoadingController({getCoinMintAddress:()=>mint,coinLoadId:1,coinTradeEstimate:{mint},EXPLORE_CLUSTER:'mainnet-beta',apiRequest:async()=>{reads++;return {available:false};}});
  update({detail:{path:`/api/tokens/${mint}/onchain`}});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,0);
});
