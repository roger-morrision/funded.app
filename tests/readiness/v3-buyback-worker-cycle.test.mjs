import test from 'node:test';
import assert from 'node:assert/strict';
import {attemptV3Buyback,SAME_VAULT_SIGNING_COOLDOWN_MS} from '../../server/v3-buyback-attempts.mjs';
const mints=['11111111111111111111111111111111','So11111111111111111111111111111111111111112'];
const pending=mints.map(mint=>({mint,sourceCollectionSignature:'onchain',status:'queued',amountLamports:'10000'}));
const options=()=>({pending,priceSignerReady:true,triggerReached:true,retryAt:new Map(),now:()=>1000});
const proof={status:200,result:{status:'finalized',finalized:true,balanceDeltaVerified:true,burnInstructionVerified:true,signature:'fixture-signature'}};
test('an unknown attempt ends the cycle, backs off its source, and lets another source run next',async()=>{
  const args=options(),calls=[];
  const first=await attemptV3Buyback({...args,request:async path=>{calls.push(path);throw Error('timeout');}});
  assert.equal(calls.length,1);assert.equal(first.attemptFailed,true);
  assert.equal(args.retryAt.get(`${mints[0]}:onchain`),601000);
  const second=await attemptV3Buyback({...args,lastAttempted:first.lastAttempted,request:async path=>{calls.push(path);return proof;}});
  assert.equal(calls.length,2);assert(calls[1].includes(mints[1]));assert.equal(second.attemptFailed,false);
});
test('successful sources rotate instead of starving later allocations',async()=>{
  const args=options(),calls=[];
  const request=async path=>{calls.push(path);return proof;};
  const first=await attemptV3Buyback({...args,request});
  await attemptV3Buyback({...args,request,lastAttempted:first.lastAttempted});
  assert.equal(calls.length,2);assert(calls[0].includes(mints[0]));assert(calls[1].includes(mints[1]));
});
test('HTTP success without finalized balance and burn proof remains blocked',async()=>{
  const logs=[],args=options();
  const result=await attemptV3Buyback({...args,request:async()=>({status:200,result:{status:'finalized',signature:'unverified'}}),log:event=>logs.push(event)});
  assert.equal(result.attemptFailed,true);assert.equal(logs[0].signature,null);assert.equal(logs[0].outcome,'pending-or-blocked');
});
test('unavailable execution remains retryable and still permits only one attempt per cycle',async()=>{
  const args=options();let calls=0;
  const result=await attemptV3Buyback({...args,request:async()=>{calls++;return{status:503,result:{error:'RPC unavailable'}};}});
  assert.equal(calls,1);assert.equal(result.attemptFailed,true);assert.equal(args.retryAt.size,0);
});
test('price-signer unavailability blocks new executions but permits recorded-signature reconciliation',async()=>{
  const args=options();let calls=0;
  const request=async()=>{calls++;return proof;};
  await attemptV3Buyback({...args,priceSignerReady:false,request});assert.equal(calls,0);
  await attemptV3Buyback({...args,priceSignerReady:false,pending:[{...pending[0],status:'verification-pending',amountLamports:null}],request});
  assert.equal(calls,1);
});
test('shutdown is checked before any execution request',async()=>{
  let calls=0;
  await assert.rejects(attemptV3Buyback({...options(),assertRunning:()=>{throw Error('stopping');},request:async()=>{calls++;}}),/stopping/);
  assert.equal(calls,0);
});
test('sources in timeout backoff remain deferred rather than reporting execution ready',async()=>{
  const args=options();for(const row of pending)args.retryAt.set(`${row.mint}:onchain`,601000);
  const result=await attemptV3Buyback({...args,request:async()=>{throw Error('must not execute');}});
  assert.equal(result.deferred,true);assert.equal(result.attemptFailed,false);
});
const sameMint=['2','3','4'].map(ch=>({mint:mints[0],sourceCollectionSignature:ch.repeat(88),status:'queued',amountLamports:'10000'}));
test('a second order for the same mint waits out the signing window instead of being rejected and backed off',async()=>{
  let clock=1000;const calls=[];
  const args={pending:sameMint,priceSignerReady:true,triggerReached:true,retryAt:new Map(),mintCooldown:new Map(),now:()=>clock};
  const request=async path=>{calls.push(path);return proof;};
  const first=await attemptV3Buyback({...args,request});
  assert.equal(calls.length,1);
  const early=await attemptV3Buyback({...args,request,lastAttempted:first.lastAttempted});
  assert.equal(calls.length,1);assert.equal(early.deferred,true);assert.equal(early.attemptFailed,false);assert.equal(args.retryAt.size,0);
  clock+=SAME_VAULT_SIGNING_COOLDOWN_MS+1;
  await attemptV3Buyback({...args,request,lastAttempted:first.lastAttempted});
  assert.equal(calls.length,2);
});
test('the signing window also follows a timed-out attempt, and other mints are unaffected',async()=>{
  const args={pending:[sameMint[0],{...pending[1],sourceCollectionSignature:'5'.repeat(88)}],priceSignerReady:true,triggerReached:true,
    retryAt:new Map(),mintCooldown:new Map(),now:()=>1000};
  const calls=[];
  const first=await attemptV3Buyback({...args,request:async path=>{calls.push(path);throw Error('timeout');}});
  assert.equal(first.attemptFailed,true);assert.equal(args.mintCooldown.get(mints[0]),1000+SAME_VAULT_SIGNING_COOLDOWN_MS);
  await attemptV3Buyback({...args,lastAttempted:first.lastAttempted,request:async path=>{calls.push(path);return proof;}});
  assert.equal(calls.length,2);assert(calls[1].includes(mints[1]));
});
test('reconciling a recorded signature is not delayed by the signing window',async()=>{
  const args={pending:[{...sameMint[0],status:'verification-pending',amountLamports:null}],priceSignerReady:true,triggerReached:true,
    retryAt:new Map(),mintCooldown:new Map([[mints[0],10**9]]),now:()=>1000};
  let calls=0;
  await attemptV3Buyback({...args,request:async()=>{calls++;return proof;}});
  assert.equal(calls,1);
});
