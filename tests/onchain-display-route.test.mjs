import test from 'node:test';
import assert from 'node:assert/strict';
import {createOnchainDisplayRoute} from '../server/routes/onchain-display.mjs';
const mint='11111111111111111111111111111111';
test('display route shares one finalized read and returns source freshness on either network',async()=>{
  for(const cluster of ['devnet','mainnet-beta']){
    let reads=0;const replies=[];
    const handle=createOnchainDisplayRoute({cluster,readSnapshot:async()=>{reads++;await new Promise(resolve=>setImmediate(resolve));return {slot:42,curve:{slot:42}};},respond:(_res,status,body)=>replies.push({status,body})});
    await Promise.all(Array.from({length:5},()=>handle({method:'GET'},{},new URL(`http://localhost/api/tokens/${mint}/onchain`))));
    assert.equal(reads,1);assert.equal(replies[0].status,200);assert.equal(replies[0].body.freshness.sourceSlot,42);assert.equal(replies[0].body.cluster,cluster);
  }
});
test('display failures return unavailable and invalid addresses do not trigger provider work',async()=>{
  let status,reads=0;const handle=createOnchainDisplayRoute({cluster:'devnet',readSnapshot:async()=>{reads++;throw Error('offline');},respond:(_res,value)=>status=value});
  await handle({method:'GET'},{},new URL('http://localhost/api/tokens/invalid/onchain'));assert.equal(status,400);assert.equal(reads,0);
  await handle({method:'GET'},{},new URL(`http://localhost/api/tokens/${mint}/onchain`));assert.equal(status,503);
});
