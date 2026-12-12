import test from 'node:test';
import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {createDisplayAccountStore,withDisplayAccounts} from '../server/live/account-state.mjs';
const a=new PublicKey('11111111111111111111111111111111'),b=new PublicKey('So11111111111111111111111111111111111111112');
const info=n=>({owner:a,data:Buffer.from([n]),lamports:n,executable:false});
const event=(slot,cluster='devnet')=>({cluster,sourceSlot:slot,commitment:'finalized',observedAt:100,indexedAt:100});

test('display reads require coherent fresh slots and reject cross-cluster or older updates',()=>{
  const store=createDisplayAccountStore({cluster:'devnet',now:()=>200});
  store.write(a,info(1),event(10));store.write(b,info(2),event(11));
  assert.equal(store.batch([a,b]),null);
  assert.equal(store.write(a,info(0),event(9)),false);
  assert.equal(store.write(a,info(0),event(12,'mainnet-beta')),false);
  store.write(a,info(3),event(11));
  assert.equal(store.batch([a,b]).context.slot,11);
  assert.equal(store.batch([a,b],{minContextSlot:12}),null);
});

test('shared display reads avoid provider work and expired state falls back to HTTP',async()=>{
  let now=200,calls=0;const store=createDisplayAccountStore({cluster:'devnet',now:()=>now,maxAgeMs:1000});
  store.write(a,info(1),event(10));
  const connection=withDisplayAccounts({getMultipleAccountsInfoAndContext:async()=>{calls++;return {context:{slot:20},value:[info(2)]};}},store);
  assert.equal((await connection.getMultipleAccountsInfoAndContext([a],'confirmed')).value[0].data[0],1);assert.equal(calls,0);
  now=2000;assert.equal((await connection.getMultipleAccountsInfoAndContext([a],'confirmed')).context.slot,20);assert.equal(calls,1);
});

test('account cache bounds memory and invalidates removed subscriptions',()=>{
  const store=createDisplayAccountStore({cluster:'devnet',now:()=>200,maxEntries:1});
  store.write(a,info(1),event(10));store.write(b,info(2),event(10));
  assert.equal(store.batch([a]),null);assert.equal(store.stats().entries,1);
  store.remove(b);assert.equal(store.batch([b]),null);
});
test('a provider behind a streamed account slot cannot replace the live display state',async()=>{
  const store=createDisplayAccountStore({cluster:'devnet',now:()=>200});
  store.write(a,info(1),event(15));store.write(b,info(2),event(16));
  const connection=withDisplayAccounts({getMultipleAccountsInfoAndContext:async()=>({context:{slot:14},value:[info(0),info(0)]})},store);
  await assert.rejects(connection.getMultipleAccountsInfoAndContext([a,b],'confirmed'),/behind|required|regress/i);
});
