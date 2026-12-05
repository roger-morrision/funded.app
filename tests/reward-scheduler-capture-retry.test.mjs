import test from 'node:test';
import assert from 'node:assert/strict';
import {createRewardScheduler} from '../server/reward-scheduler.mjs';
import {REWARD_LEDGER_UNCHANGED} from '../server/automatic-reward-store.mjs';

const MINT='So11111111111111111111111111111111111111112';
const make=({lastAt=null,failures=0,cluster='devnet'}={})=>{
  const state={programs:{[MINT]:{mint:MINT,enabled:true,sampleIntervalSeconds:60}},
    holderSnapshots:lastAt===null?{}:{[MINT]:[{at:lastAt}]}};
  const store={transaction:async fn=>{const r=await fn(state);return r===REWARD_LEDGER_UNCHANGED?undefined:r;}};
  let calls=0;
  const indexer={capture:async()=>{calls++;if(calls<=failures)throw new Error('429 Too Many Requests');return {mint:MINT};}};
  const scheduler=createRewardScheduler({store,indexer,chain:{cluster},cluster,captureRetryMs:0});
  return {scheduler,calls:()=>calls};
};
const quiet=async fn=>{const e=console.error;console.error=()=>{};try{return await fn();}finally{console.error=e;}};

test('a snapshot that fails once is retried and succeeds', async () => {
  const {scheduler,calls}=make({failures:1});
  const out=await scheduler.captureDue(1000);
  assert.equal(out.captured.length,1);assert.equal(out.failures.length,0);assert.equal(calls(),2);
});

test('on Devnet a recent good snapshot keeps distributions available through a short outage', () => quiet(async () => {
  const {scheduler}=make({lastAt:900,failures:9});
  const out=await scheduler.captureDue(1000);
  assert.equal(out.captured.length,0);assert.equal(out.failures.length,0);
}));

test('a stale or missing snapshot still reports indexing unavailable', () => quiet(async () => {
  assert.equal((await make({lastAt:100,failures:9}).scheduler.captureDue(1000)).failures.length,1);
  assert.equal((await make({failures:9}).scheduler.captureDue(1000)).failures.length,1);
}));

test('Mainnet never uses the outage grace', () => quiet(async () => {
  const {scheduler}=make({lastAt:900,failures:9,cluster:'mainnet-beta'});
  assert.equal((await scheduler.captureDue(1000)).failures.length,1);
}));
