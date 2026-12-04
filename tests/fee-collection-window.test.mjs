import assert from 'node:assert/strict';
import test from 'node:test';
import {collectFeeCandidates,feeCollectionIntervalMs} from '../scripts/fee-collector-loop.mjs';

const lifecycle={assertRunning(){}};
function setup(){
  const calls=[];
  const request=async(path)=>{
    if(path.includes('fee-activity'))return {overview:{available:true,pump:{status:'confirmed',accruedLamports:'20000000'}}};
    calls.push(path);
    return {scope:'per-mint-v3',status:'collected',onchainVerified:true,signature:'sig'};
  };
  return {calls,request};
}

test('a mint is collected once per window', async()=>{
  const {calls,request}=setup();let t=1000;
  const lastCollectedAt=new Map();
  const run=()=>collectFeeCandidates({candidates:[{mint:'M'}],pausedMints:new Set(),lifecycle,request,
    minimumLamports:()=>10_000_000n,onError(){},minIntervalMs:600,lastCollectedAt,now:()=>t});
  assert.equal((await run()).collected,1);
  t+=100;assert.equal((await run()).collected,0);
  t+=600;assert.equal((await run()).collected,1);
  assert.equal(calls.length,2);
});

test('no window collects every time', async()=>{
  const {calls,request}=setup();
  const run=()=>collectFeeCandidates({candidates:[{mint:'M'}],pausedMints:new Set(),lifecycle,request,
    minimumLamports:()=>10_000_000n,onError(){}});
  await run();await run();
  assert.equal(calls.length,2);
});
