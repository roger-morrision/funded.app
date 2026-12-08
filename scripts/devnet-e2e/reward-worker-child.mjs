// This child runs the real scheduler/chain/store. Only its transport boundary is
// fault-injected. It must never run as an app worker or share an app ledger.
import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import {PublicKey} from '@solana/web3.js';
import {createRewardScheduler} from '../../server/reward-scheduler.mjs';
import {requirePayoutAttempt} from '../../server/reward-payout-journal.mjs';
import {attemptIdentity,guardPayoutBroadcast,bitmapProbe,bitmapProbeAttempt,guardBitmapPayoutBroadcast,probePayoutMaximumDebit} from './reward-worker-acceptance.mjs';
import {loadProbe,probeConnection,probeAuthority,probeChain,oneProbeRow,enforceFeeAndReserve,parseProbeWire,executeProbeScheduler,instrumentProbeSigner,guardBitmapProbeSignature} from './reward-worker-runtime.mjs';

const {values}=parseArgs({options:{plan:{type:'string'},digest:{type:'string'},mode:{type:'string'}}});
assert(process.send,'Reward child requires a parent IPC channel.');
assert(['crash','timeout-recovery','recovery'].includes(values.mode),'Unknown child mode.');
const {spec,store}=await loadProbe(values.plan,values.digest),connection=await probeConnection();
const savedAttempt=row=>bitmapProbe(spec)?row.bitmapPayoutAttempts&&Object.keys(row.bitmapPayoutAttempts).length?bitmapProbeAttempt(row):null:row.payoutAttempts?.[spec.recipient];
let plan=await oneProbeRow(store,spec),original=savedAttempt(plan);
const recipients=bitmapProbe(spec)?spec.recipients:[spec.recipient];
const counters={broadcastCalls:0,freshBlockhashCalls:0,signingCalls:0,confirmationCalls:0,injectedReadTimeouts:0};
if(values.mode==='crash'){
  assert(!original,'An existing attempt can only be reconciled.');
  const latest=connection.getLatestBlockhash.bind(connection);
  connection.getLatestBlockhash=(...args)=>{counters.freshBlockhashCalls++;return latest(...args);};
  const actualSend=connection.sendRawTransaction.bind(connection);
  const gate=(bitmapProbe(spec)?guardBitmapPayoutBroadcast:guardPayoutBroadcast)({store,planId:plan.id,recipient:spec.recipient,manifest:spec.plan.manifest,
    verify:async(attempt,savedPlan)=>{
      const options={plan:savedPlan,leaf:savedPlan.manifest.leaves[0],connection,
        programId:spec.programId,currentAuthority:spec.authority,cluster:'devnet',expectedProgramDataSha256:spec.programDataSha256};
      if(bitmapProbe(spec))(await import('../../server/reward-bitmap-attempt.mjs')).requireBitmapPayoutAttempt(attempt,options);
      else requirePayoutAttempt(attempt,options);
      await enforceFeeAndReserve(connection,parseProbeWire(Buffer.from(attempt.transactionBase64,'base64')),spec,probePayoutMaximumDebit(spec));
    },broadcast:async(wire,options)=>{counters.broadcastCalls++;return actualSend(wire,options);}});
  let acknowledgedAttempt=null;
  connection.sendRawTransaction=async(wire,options)=>{
    await gate(wire,options);const saved=await oneProbeRow(store,spec);
    acknowledgedAttempt=savedAttempt(saved);counters.injectedSubmissionTimeouts=1;
    // The real RPC acknowledged the signed transaction. Lose that acknowledgement
    // at the worker boundary so finalizedSend must handle an ambiguous timeout.
    throw Error('Injected network timeout after real payout submission acknowledgement.');
  };
  const status=connection.getSignatureStatuses.bind(connection);
  connection.getSignatureStatuses=async(...args)=>{
    if(acknowledgedAttempt&&args[0]?.includes(acknowledgedAttempt.signature)){
      counters.blockedConfirmationPolls=1;
      process.send({type:'submitted-before-worker-confirmation',...attemptIdentity(acknowledgedAttempt),counters});
      // Reaching this point proves production caught the transport timeout.
      // IPC keeps this child alive until SIGKILL, before any confirmation RPC.
      await new Promise(()=>{});
    }
    counters.confirmationCalls++;return status(...args);
  };
}else{
  assert(original,'Recovery requires the original durable payout attempt.');
  connection.sendRawTransaction=async()=>{counters.broadcastCalls++;throw Error('Recovery broadcast prohibited.');};
  connection.getLatestBlockhash=async()=>{counters.freshBlockhashCalls++;throw Error('Recovery fresh signing prohibited.');};
  if(values.mode==='timeout-recovery')for(const method of ['getSignatureStatuses','getTransaction']){
    const originalRead=connection[method].bind(connection);
    connection[method]=async(...args)=>{
      if(JSON.stringify(args[0]).includes(original.signature)){counters.injectedReadTimeouts++;throw Error('Injected network timeout during saved-attempt recovery.');}
      return originalRead(...args);
    };
  }
}
// Recovery deliberately has no production signer handle or credential loader.
let signer;
if(values.mode==='crash'){
  signer=instrumentProbeSigner(probeAuthority(spec),counters,{beforeSign:bytes=>bitmapProbe(spec)?guardBitmapProbeSignature(connection,spec,bytes):undefined});
}
else signer={publicKey:new PublicKey(spec.authority),remoteSign:async()=>{
  counters.signingCalls++;throw Error('Recovery signing prohibited.');}};
const chain=probeChain(connection,spec,signer),scheduler=createRewardScheduler({store,chain,indexer:{},cluster:'devnet',captureSnapshots:false});
const deadline=Date.now()+120000;
for(;;){
  await executeProbeScheduler(scheduler,spec);plan=await oneProbeRow(store,spec);
  const attempt=savedAttempt(plan),payments=recipients.map(recipient=>plan.payments?.[recipient]);
  if(values.mode==='timeout-recovery'){
    assert(counters.injectedReadTimeouts>0,'Timeout fault was not exercised.');assert(payments.every(payment=>payment?.status!=='paid'));
    assert.equal(attempt.state,'prepared');assert.deepEqual(attemptIdentity(attempt),attemptIdentity(original));break;
  }
  if(payments.every(payment=>payment?.status==='paid')){
    assert.equal(attempt.state,'verified');
    for(const recipient of recipients)assert.equal(plan.payoutAttempts[recipient].proof.payoutTransactionVerified,true);
    assert.deepEqual(attemptIdentity(attempt),attemptIdentity(original));
    const before=JSON.stringify(plan.payments);await executeProbeScheduler(scheduler,spec);
    plan=await oneProbeRow(store,spec);assert.equal(JSON.stringify(plan.payments),before,'Duplicate pass changed payment records.');break;
  }
  assert(Date.now()<deadline,'Original payout remains unknown; retain journal and reconcile without replacement.');
  await new Promise(resolve=>setTimeout(resolve,1000));
}
assert.equal(counters.broadcastCalls,0);assert.equal(counters.freshBlockhashCalls,0);assert.equal(counters.signingCalls,0);
process.send({type:'completed',mode:values.mode,counters,identity:attemptIdentity(savedAttempt(plan)),
  attemptState:savedAttempt(plan).state,payment:plan.payments?.[spec.recipient]||null,payments:plan.payments,
  memberAttempts:plan.payoutAttempts,proof:bitmapProbe(spec)?savedAttempt(plan).proofs:plan.payoutAttempts[spec.recipient].proof||null});
process.disconnect();
