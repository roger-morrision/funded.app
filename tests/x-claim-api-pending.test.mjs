import test from 'node:test';
import assert from 'node:assert/strict';
import {apiRequest} from '../client.js';
import {claimAllXRewards} from '../src/features/rewards/x-claim-all.js';

const mint='11111111111111111111111111111111';
const path=`/api/tokens/${mint}/v3-x-claim-batch/execute`;
const pending={status:'verification-pending',code:'X_WALLET_ORIGINAL_PENDING',mint,wallet:'receiving-wallet',originalOnly:true,error:'Retain this original receipt.',transaction:'must-not-be-copied',knownUserNetworkFeesLamports:'9000'};
const response=async(t,url,status,data)=>{
 let calls=0;
 t.mock.method(globalThis,'fetch',async(input,options)=>{calls++;assert.equal(input,url);assert.equal(options.method,'POST');return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});});
 let rejection;try{await apiRequest(url,{method:'POST',body:{}});}catch(error){rejection=error;}
 assert.ok(rejection,'Expected a rejected HTTP response');assert.equal(calls,1);return rejection;
};

for(const status of [409,503])test(`X original-only HTTP ${status} stays pending before any wallet approval`,async t=>{
 const error=await response(t,path,status,pending);
 assert.equal(error.code,'X_WALLET_ORIGINAL_PENDING');assert.equal(error.originalOnly,true);
 assert.equal(error.status,status);assert.equal(error.message,'Retain this original receipt.');
 assert.equal(error.transaction,undefined);assert.equal(error.knownUserNetworkFeesLamports,undefined);
});

test('pending metadata cannot escape another route, mismatched mint or malformed original-only response',async t=>{
 for(const [url,data] of [['/api/ordinary',pending],[path,{...pending,mint:'another-mint'}],[path,{...pending,originalOnly:'true'}],[path,{...pending,status:'paid'}],[path,{...pending,code:'ARBITRARY_SERVER_CODE'}]]){
  const error=await response(t,url,409,data);
  assert.equal(error.code,undefined);assert.equal(error.originalOnly,undefined);
  t.mock.restoreAll();
 }
});

test('claim-all retains an HTTP original-only outcome as pending before wallet approval',async t=>{
 let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response(JSON.stringify(pending),{status:409,headers:{'content-type':'application/json'}});});
 const result=await claimAllXRewards({session:{address:'receiving-wallet'},load:async()=>[{scope:'per-mint-v3',mint,canPrepare:true,amountLamports:'200000'}],
  ensureSession:async()=>true,assertCurrent:()=>{},request:apiRequest});
 assert.equal(result.pending,1);assert.equal(result.failures.length,0);assert.equal(calls,1);
});
