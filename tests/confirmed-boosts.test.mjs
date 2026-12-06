import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfirmedBoosts} from '../src/features/boost/confirmed-boosts.js';
import {activeBoosts} from '../boost-offer.js';
const mint='38M2z4UCfZEkUHFzD48vhKQhFhNyRGto8pZbLjNipump';
const now=Date.now();
const receipt={mint,cluster:'mainnet-beta',adminBoost:true,status:'finalized',signature:'1'.repeat(88),
  packageId:'10x',multiplier:10,startsAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+3600000).toISOString()};
receipt.active=activeBoosts([receipt],now,'mainnet-beta')[mint];
test('server-confirmed boost total survives stale empty reads without doubling and respects expiry',()=>{
  let time=now;const cache=createConfirmedBoosts({now:()=>time,maxAgeMs:100});
  cache.remember(receipt,'mainnet-beta');
  assert.equal(cache.merge({},'mainnet-beta')[mint].multiplier,10);
  assert.equal(cache.merge({[mint]:receipt.active},'mainnet-beta')[mint].multiplier,10);
  assert.deepEqual(cache.merge({},'devnet'),{});
  const newer=activeBoosts([receipt,{...receipt,signature:'2'.repeat(88)}],now,'mainnet-beta');
  assert.equal(cache.merge(newer,'mainnet-beta')[mint].multiplier,20);
  time+=100;assert.deepEqual(cache.merge({},'mainnet-beta'),{});
});
test('unconfirmed or wrong-network admin boost responses cannot add badges',()=>{
  const cache=createConfirmedBoosts();
  for(const invalid of [{...receipt,status:'pending'},{...receipt,cluster:'devnet'},{...receipt,active:null},{...receipt,signature:null}])
    assert.throws(()=>cache.remember(invalid,'mainnet-beta'));
  assert.deepEqual(cache.merge({},'mainnet-beta'),{});
});
test('a browser clock slightly behind the server still verifies the confirmed boost',()=>{
  const serverNow=now+30_000;
  const skewed={...receipt,startsAt:new Date(serverNow).toISOString(),expiresAt:new Date(serverNow+3600000).toISOString()};
  skewed.active=activeBoosts([skewed],serverNow,'mainnet-beta')[mint];
  const cache=createConfirmedBoosts({now:()=>now});
  cache.remember(skewed,'mainnet-beta');
  assert.equal(cache.merge({},'mainnet-beta')[mint].multiplier,10);
});
test('a boost starting far in the future is not accepted as confirmed',()=>{
  const later=now+3_600_000;
  const future={...receipt,startsAt:new Date(later).toISOString(),expiresAt:new Date(later+3600000).toISOString()};
  future.active=activeBoosts([future],later,'mainnet-beta')[mint];
  assert.throws(()=>createConfirmedBoosts({now:()=>now}).remember(future,'mainnet-beta'));
});
