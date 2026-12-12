import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as turn} from 'node:timers/promises';
import {apiRequest} from '../client.js';
import {claimAllXRewards} from '../src/features/rewards/x-claim-all.js';
import {claimXRewardsBatch,claimXReward} from '../src/features/rewards/claim-x-reward.js';
import {walletPayingRequest,walletPaying} from '../src/features/shared/wallet-claim.js';

const mint='11111111111111111111111111111111';
const path=`/api/tokens/${mint}/v3-x-claim-batch/execute`;
const pending={status:'verification-pending',code:'X_WALLET_ORIGINAL_PENDING',mint,wallet:'receiving-wallet',originalOnly:true,error:'Retain this original receipt.',transaction:'must-not-be-copied',knownUserNetworkFeesLamports:'9000'};
const unusable={...pending,blockingOriginalStatus:'wallet-approval-unusable',retryable:false,walletSignatureRetained:true,authoritySigningStarted:false};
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

test('an absent X batch status job stays original-only through HTTP without another execute',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
 const requests=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  requests.push([url,JSON.parse(options.body)]);
  const verifying=url===path;
  return new Response(JSON.stringify(verifying?{status:'verifying',retryable:true}:{...pending,code:'X_WALLET_CLAIM_PENDING'}),
    {status:verifying?202:409,headers:{'content-type':'application/json'}});
 });
 const claim=claimXRewardsBatch({session:{address:'receiving-wallet'},mint,ensureSession:async()=>true,assertCurrent(){},
   request:walletPaying(apiRequest,()=>assert.fail('A missing status job cannot request approval'))});
 const rejected=assert.rejects(claim,error=>error.code==='X_WALLET_CLAIM_PENDING'&&error.originalOnly===true);
 await turn();t.mock.timers.tick(1000);await rejected;
 assert.deepEqual(requests,[[path,{expectedReceivingWallet:'receiving-wallet'}],
   [path.replace(/\/execute$/,'/status'),{expectedReceivingWallet:'receiving-wallet'}]]);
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

test('HTTP X diagnostics retain only the exact unusable wallet approval fields and public identity',async t=>{
 const error=await response(t,path,409,{...unusable,signingToken:'must-not-be-copied',secret:'must-not-be-copied'});
 assert.equal(error.blockingOriginalStatus,'wallet-approval-unusable');
 assert.equal(error.retryable,false);assert.equal(error.walletSignatureRetained,true);assert.equal(error.authoritySigningStarted,false);
 assert.equal(error.mint,mint);assert.equal(error.wallet,'receiving-wallet');
 assert.equal(error.signingToken,undefined);assert.equal(error.secret,undefined);assert.equal(error.transaction,undefined);
});

test('actual API and wallet wrapper classify an unusable approval only for the requested mint and receiving wallet',async t=>{
 for(const claim of [claimXRewardsBatch,claimXReward])for(const patch of [{},{wallet:'other-wallet'},{wallet:undefined},{mint:'other-mint'},{mint:undefined},{blockingOriginalStatus:'unknown'},{retryable:true},{retryable:'false'},{walletSignatureRetained:false},{walletSignatureRetained:'true'},{authoritySigningStarted:true},{authoritySigningStarted:undefined}]){
  let requests=0,approvals=0;
  t.mock.method(globalThis,'fetch',async()=>{requests++;return new Response(JSON.stringify({...unusable,...patch}),{status:409,headers:{'content-type':'application/json'}});});
  const session={address:'receiving-wallet',provider:{signTransaction:()=>{approvals++;assert.fail('Blocked original requested a new signature');}}};
  const app={apiRequest,assertWalletSessionCurrent:()=>{}};
  let error;try{await claim({session,mint,collectionSignature:'original',amountLamports:'200000',ensureSession:async()=>true,assertCurrent:()=>{},request:walletPayingRequest(app,session)});}catch(value){error=value;}
  assert.ok(error);assert.equal(requests,1);assert.equal(approvals,0);
  assert.equal(error.blockingOriginalStatus,Object.keys(patch).length?undefined:'wallet-approval-unusable');
  if(!Object.keys(patch).length)assert.match(error.message,/Saved approval needs review/);
  t.mock.restoreAll();
 }
});

test('claim-all counts proved unusable originals separately from unknown pending without retrying or changing fee totals',async t=>{
 let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response(JSON.stringify(unusable),{status:409,headers:{'content-type':'application/json'}});});
 const result=await claimAllXRewards({session:{address:'receiving-wallet'},load:async()=>[{scope:'per-mint-v3',mint,canPrepare:true,amountLamports:'200000'}],ensureSession:async()=>true,assertCurrent:()=>{},request:apiRequest});
 assert.equal(result.blocked,1);assert.equal(result.pending,0);assert.equal(result.paidLamports,0n);assert.equal(result.failures.length,0);assert.equal(result.walletFeeSummary,undefined);assert.equal(calls,1);
});

test('a blocked original retains earlier verified receiving-wallet fees after the prior explicit phase without another approval',async t=>{
 let requests=0,approvals=0;
 const phase={status:'awaiting-wallet-signature',mode:'x-recipient-wallet-v1',phase:'reserve',mint,wallet:'receiving-wallet',recipient:'receiving-wallet',feePayer:'receiving-wallet',accountRentPayer:'app-authority',walletApprovalId:'a'.repeat(64),transaction:'inert-prepared',quotedNetworkFeeLamports:'10000',maximumNetworkFeeLamports:'5010000',maximumPriorityFeeLamports:'5000000',maximumWalletDebitLamports:'5010000',authorityAccountRentLamports:'1000',knownUserNetworkFeesLamports:'9000'};
 t.mock.method(globalThis,'fetch',async()=>{requests++;return new Response(JSON.stringify(requests===1?phase:unusable),{status:requests===1?200:409,headers:{'content-type':'application/json'}});});
 const result=await claimAllXRewards({session:{address:'receiving-wallet'},load:async()=>[{scope:'per-mint-v3',mint,canPrepare:true,amountLamports:'200000'}],ensureSession:async()=>true,assertCurrent:()=>{},
  request:walletPaying(apiRequest,async()=>{approvals++;return{walletSignedTransaction:'inert-signed'};})});
 assert.equal(result.blocked,1);assert.equal(result.pending,0);assert.equal(result.walletFeeSummary.pendingNetworkFeesLamports,'9000');
 assert.equal(result.walletFeeSummary.pendingFeeCoverage,'partial-lower-bound');assert.equal(result.walletFeeSummary.netLamports,null);
 assert.equal(requests,2);assert.equal(approvals,1);
});

test('unusable original fee coverage requires its captured outer claim scope',async()=>{
 for(const scope of [{},{feeSummaryScope:'captured-outer-claim',outerClaimFeeScopeHash:'a'.repeat(64)}]){
  const result=await claimAllXRewards({session:{address:'receiving-wallet'},load:async()=>[{scope:'per-mint-v3',mint,canPrepare:true,amountLamports:'200000'}],ensureSession:async()=>true,assertCurrent:()=>{},
   request:async()=>({data:{...unusable,...scope,userFeeCoverage:'complete-retained-originals'}})});
  assert.equal(result.walletFeeSummary.pendingFeeCoverage,Object.keys(scope).length?'complete-retained-originals':'partial-lower-bound');
  assert.equal(result.walletFeeSummary.netLamports,null);
 }
});

test('a blocked coin with unknown costs prevents a full net total across otherwise verified payouts',async()=>{
 const blockedMint='22222222222222222222222222222222';
 const result=await claimAllXRewards({session:{address:'receiving-wallet'},load:async()=>[mint,blockedMint].map(mint=>({scope:'per-mint-v3',mint,canPrepare:true,amountLamports:'200000'})),ensureSession:async()=>true,assertCurrent:()=>{},
  request:async path=>({data:path.includes(blockedMint)?{...unusable,mint:blockedMint,knownUserNetworkFeesLamports:undefined}:{status:'paid',mint,wallet:'receiving-wallet',collections:['original'],amountLamports:'200000',payment:{signature:'verified-payout',finalized:true,balanceDeltaVerified:true,amount:'200000',walletNetworkFeesLamports:'10000',feeCoverage:'complete-retained-originals',netClaimLamports:'190000'}}})});
 assert.equal(result.blocked,1);assert.equal(result.paidLamports,200000n);assert.equal(result.walletFeeSummary.knownNetworkFeesLamports,'10000');
 assert.equal(result.walletFeeSummary.complete,false);assert.equal(result.walletFeeSummary.netLamports,null);
});

test('unbound read-only X diagnostics keep unknown originals pending without mutating or copying private fields',async()=>{
 for(const immutable of ['frozen','nonconfigurable']){
  const original=Object.assign(new Error('Retain this original receipt.'),{...unusable,status:409,wallet:'another-receiving-wallet',signingToken:'private-token',secret:'private-value'});
  if(immutable==='frozen')Object.freeze(original);
  else Object.defineProperty(original,'blockingOriginalStatus',{value:'wallet-approval-unusable',configurable:false,writable:false});
  let requests=0;
  await assert.rejects(claimXRewardsBatch({session:{address:'receiving-wallet'},mint,ensureSession:async()=>true,assertCurrent:()=>{},request:async()=>{requests++;throw original;}}),error=>{
   assert.notEqual(error,original);assert.equal(error.message,'Retain this original receipt.');
   assert.equal(error.status,409);assert.equal(error.code,'X_WALLET_ORIGINAL_PENDING');assert.equal(error.originalOnly,true);
   for(const key of ['blockingOriginalStatus','retryable','walletSignatureRetained','authoritySigningStarted','mint','wallet','knownUserNetworkFeesLamports','transaction','signingToken','secret','cause'])assert.equal(error[key],undefined);
   return true;
  });
  assert.equal(requests,1);assert.equal(original.blockingOriginalStatus,'wallet-approval-unusable');assert.equal(original.wallet,'another-receiving-wallet');
 }
 const ordinary=Object.freeze(Object.assign(new Error('Still checking the original.'),{status:503,code:'X_WALLET_CLAIM_PENDING',originalOnly:true,retryable:true}));
 await assert.rejects(claimXRewardsBatch({session:{address:'receiving-wallet'},mint,ensureSession:async()=>true,assertCurrent:()=>{},request:async()=>{throw ordinary;}}),error=>error===ordinary);
});
