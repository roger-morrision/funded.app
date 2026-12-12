import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveHub} from '../server/live/hub.mjs';
const path='/api/analytics/summary';
const turn=()=>new Promise(resolve=>setImmediate(resolve));

test('an invalidation during refresh triggers one follow-up read',async()=>{
  const pending=[];let reads=0;
  const hub=createLiveHub({read:()=>{reads++;return new Promise(resolve=>pending.push(resolve));}});
  const loading=hub.load(path);await turn();
  hub.refreshDemanded(path);hub.refreshDemanded(path);
  pending.shift()({status:200,body:'{"version":1}'});await loading;await turn();
  assert.equal(reads,2);
  pending.shift()({status:200,body:'{"version":2}'});await turn();
  assert.equal(JSON.parse(hub.snapshot(path).body).version,2);
});

test('source provenance remains distinct from snapshot refresh time',async()=>{
  const hub=createLiveHub({now:()=>5000,read:async()=>({status:200,body:'{}',freshness:{cluster:'devnet',sourceSlot:10,commitment:'finalized',observedAt:1000,indexedAt:1100}})});
  await hub.load(path);
  assert.equal(hub.snapshot(path).freshness.sourceSlot,10);
  assert.equal(hub.snapshot(path).freshness.observedAt,1000);
  assert.equal(hub.snapshot(path).at,5000);
});
