import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as turn} from 'node:timers/promises';
import {walletPaying} from '../src/features/shared/wallet-claim.js';

test('slow claim preparation and submission poll the existing job and send the wallet approval once',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
 const calls=[],responses=[
  {status:'verifying',retryable:true},{status:'verifying',retryable:true},
  {status:'awaiting-wallet-signature',transaction:'prepared-claim'},
  {status:'verifying',retryable:true},{status:'verifying',retryable:true},
  {status:'finalized',signature:'original-payment'}];
 let approvals=0,result,error,done=false;
 const pending=walletPaying(async(path,options)=>{
  assert.equal(path,'/creator-claim');calls.push(options.body);assert.ok(responses.length,'Unexpected extra request');return{data:responses.shift()};
 },async prepared=>{approvals++;assert.equal(prepared.transaction,'prepared-claim');return{walletSignedTransaction:'original-approved-wire'};})
 ('/creator-claim',{method:'POST',body:{source:'original-source'}}).then(value=>{result=value;},value=>{error=value;}).finally(()=>{done=true;});
 for(let i=0;i<10&&!done;i++){await turn();t.mock.timers.tick(1000);}
 await pending;if(error)throw error;
 assert.equal(result.data.signature,'original-payment');assert.equal(approvals,1);
 assert.deepEqual(calls,[{source:'original-source'},{source:'original-source'},{source:'original-source'},
  {source:'original-source',walletSignedTransaction:'original-approved-wire'},{source:'original-source'},{source:'original-source'}]);
});

test('a verification job that never completes stops with a bounded retry message and never signs',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
 let result,error,done=false,calls=0;
 const pending=walletPaying(async()=>{calls++;return{data:{status:'verifying',retryable:true}};},()=>assert.fail('No prepared claim to sign'))('/claim')
  .then(value=>{result=value;},value=>{error=value;}).finally(()=>{done=true;});
 await turn();t.mock.timers.tick(120001);await turn();
 assert.equal(done,true,'The polling deadline must finish without another full request window');
 await pending;assert.equal(result,undefined);assert.match(error?.message||'',/verification.*still running|check.*claim/i);
 assert.equal(error.code,'WALLET_CLAIM_PENDING','A browser timeout does not prove the detached claim failed');
 assert.ok(calls<=2);
});

test('a timeout after wallet approval preserves the original claim and never resends the signed body',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
 const bodies=[];let approvals=0,error;
 const pending=walletPaying(async(_path,options)=>{
  bodies.push(options.body);
  return{data:bodies.length===1?{status:'awaiting-wallet-signature',transaction:'original-preparation'}:{status:'verifying',retryable:true}};
 },async()=>{approvals++;return{walletSignedTransaction:'original-wallet-approval'};})('/claim',{method:'POST',body:{source:'original-source'}})
  .catch(value=>{error=value;});
 await turn();t.mock.timers.tick(1000);await turn();t.mock.timers.tick(120001);await pending;
 assert.equal(error.code,'WALLET_CLAIM_PENDING');assert.equal(approvals,1);
 assert.equal(bodies.filter(body=>body.walletSignedTransaction).length,1);
 assert(bodies.every(body=>body.source==='original-source'));
 const completedRequests=bodies.length;t.mock.timers.tick(60000);await turn();assert.equal(bodies.length,completedRequests);
});

for(const stallAt of [1,2])test(`a stalled HTTP request ${stallAt} cannot outlive the claim deadline`,async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
 let calls=0,signal,error,done=false;
 const pending=walletPaying(async(_path,options)=>{
  calls++;if(calls===stallAt){signal=options.signal;return new Promise(()=>{});}
  return{data:{status:'verifying',retryable:true}};
 },()=>assert.fail('No wallet approval should be requested'))('/claim').catch(value=>{error=value;}).finally(()=>{done=true;});
 await turn();if(stallAt===2){t.mock.timers.tick(1000);await turn();}
 t.mock.timers.tick(120001);await turn();assert.equal(done,true,'The unresolved HTTP operation must not keep the phase alive');
 await pending;assert.match(error?.message||'',/verification.*still running/i);assert.equal(signal.aborted,true);
 assert.equal(error.code,'WALLET_CLAIM_PENDING');
});

test('caller cancellation stops the polling request without signing or resubmitting',async()=>{
 const cancellation=new AbortController();let passedSignal,calls=0;
 const pending=walletPaying(async(_path,options)=>{calls++;passedSignal=options.signal;return new Promise(()=>{});},()=>assert.fail('Cancelled claim must not sign'))
  ('/claim',{signal:cancellation.signal});
 await turn();const error=new Error('QA claim cancelled');cancellation.abort(error);
 let caught,done=false;pending.catch(value=>{caught=value;}).finally(()=>{done=true;});await turn();
 assert.equal(done,true,'Caller cancellation must end the pending request');assert.equal(caught,error);assert.equal(passedSignal.aborted,true);assert.equal(calls,1);
});

test('a previously cancelled claim starts no request or wallet approval',async()=>{
 const controller=new AbortController(),error=new Error('Already cancelled');controller.abort(error);
 await assert.rejects(walletPaying(()=>assert.fail('Cancelled request must not start'),()=>assert.fail('Must not sign'))('/claim',{signal:controller.signal}),value=>value===error);
});
