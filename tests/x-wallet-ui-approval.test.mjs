import test from'node:test';import assert from'node:assert/strict';
import{walletPaying,walletClaimSigner}from'../src/features/shared/wallet-claim.js';
import{claimAllXRewards,xWalletFeeMessage}from'../src/features/rewards/x-claim-all.js';
const path='/api/tokens/M/v3-x-claim-batch/execute';
const phase=(name,id)=>({status:'awaiting-wallet-signature',mode:'x-recipient-wallet-v1',walletApprovalId:id.repeat(64),phase:name,mint:'M',wallet:'W',recipient:'W',feePayer:'W',accountRentPayer:'A',transaction:'synthetic-'+name,
 quotedNetworkFeeLamports:'10000',maximumNetworkFeeLamports:'5010000',maximumPriorityFeeLamports:'5000000',maximumWalletDebitLamports:'5010000',authorityAccountRentLamports:'1000'});
test('X-only wallet wrapper requests each distinct explicit phase and echoes approval ID without replaying signed bodies',async()=>{
 const requests=[],approvals=[],responses=[phase('reserve','a'),phase('cycle','b'),phase('payout','c'),{status:'paid'}];
 const wrapped=walletPaying(async(p,o)=>{requests.push({path:p,body:o.body});return{data:responses.shift()};},async data=>{approvals.push(data.phase);return{walletSignedTransaction:'approved-'+data.phase};});
 const result=await wrapped(path,{method:'POST',body:{}});assert.equal(result.data.status,'paid');assert.deepEqual(approvals,['reserve','cycle','payout']);
 assert.deepEqual(requests.slice(1).map(r=>r.body.walletApprovalId),['a','b','c'].map(x=>x.repeat(64)));assert.equal(requests.length,4);
});

test('slow X approval polling stays on the signed phase job without replaying wallet bytes or requesting that approval again',async()=>{
 const requests=[],approvals=[];let current=phase('reserve','a');
 const wrapped=walletPaying(async(_path,options)=>{
  const body={...options.body};requests.push(body);
  if(body.walletSignedTransaction)return{data:{status:'verifying',retryable:true}};
  if(body.walletApprovalId){
   assert.equal(body.walletApprovalId,current.walletApprovalId);
   if(current.phase==='cycle')return{data:{status:'paid'}};
   current=phase('cycle','b');return{data:current};
  }
  return{data:current};
 },async data=>{approvals.push(data.phase);return{walletSignedTransaction:'approved-'+data.phase};});
 const result=await wrapped(path,{method:'POST',body:{}});
 assert.equal(result.data.status,'paid');assert.deepEqual(approvals,['reserve','cycle']);
 assert.deepEqual(requests.filter(r=>r.walletApprovalId&&!r.walletSignedTransaction).map(r=>r.walletApprovalId),['a','b'].map(x=>x.repeat(64)));
 assert.equal(requests.filter(r=>r.walletSignedTransaction).length,2);
});
test('same phase twice wrong receiving wallet or excessive approval count stops before another owner signature',async()=>{
 let signs=0;const repeated=phase('reserve','a');await assert.rejects(walletPaying(async()=>({data:repeated}),async()=>{signs++;return{walletSignedTransaction:'original'};})(path),e=>e.code==='X_WALLET_CLAIM_PENDING');assert.equal(signs,1);
 signs=0;let calls=0;await assert.rejects(walletPaying(async()=>({data:calls++?{...phase('cycle','b'),wallet:'OTHER'}:phase('reserve','a')}),async()=>{signs++;return{walletSignedTransaction:'original'};})(path),e=>e.code==='X_WALLET_CLAIM_PENDING');assert.equal(signs,1);
 signs=0;calls=0;await assert.rejects(walletPaying(async()=>({data:phase('funding',(calls++).toString(16))}),async()=>{signs++;return{walletSignedTransaction:'original'};})(path),e=>e.code==='X_WALLET_CLAIM_PENDING');assert.equal(signs,3);
});
test('owner rejection or a lost signed-request response remains pending original verification with no automated retry',async()=>{
 let calls=0,signs=0;await assert.rejects(walletPaying(async()=>{calls++;return{data:phase('reserve','a')};},async()=>{signs++;throw Error('Synthetic owner declined');})(path),e=>e.code==='X_WALLET_APPROVAL_STOPPED'&&/original/.test(e.message));assert.equal(calls,1);assert.equal(signs,1);
 calls=0;signs=0;await assert.rejects(walletPaying(async()=>{if(calls++)throw Error('Synthetic network timeout');return{data:phase('reserve','a')};},async()=>{signs++;return{walletSignedTransaction:'original'};})(path),e=>e.code==='X_WALLET_CLAIM_PENDING');assert.equal(calls,2);assert.equal(signs,1);
});
test('ordinary non-X wallet claims keep the existing one-approval contract',async()=>{
 let signs=0;const result=await walletPaying(async()=>({data:{status:'awaiting-wallet-signature',transaction:'ordinary'}}),async()=>{signs++;return{walletSignedTransaction:'original'};})('/api/ordinary');assert.equal(result.data.status,'awaiting-wallet-signature');assert.equal(signs,1);
});
test('X claim-all classifies rejected or unknown originals as pending and keeps gross fees and net distinct',async()=>{
 const session={address:'W'},claim={scope:'per-mint-v3',mint:'M',canPrepare:true,amountLamports:'200000'};
 const pending=await claimAllXRewards({session,load:async()=>[claim],ensureSession:async()=>true,assertCurrent:()=>{},request:async()=>{throw Object.assign(Error('Original pending'),{code:'X_WALLET_CLAIM_PENDING'});}});
 assert.equal(pending.pending,1);assert.equal(pending.failures.length,0);
 let paid=false;const result=await claimAllXRewards({session,load:async()=>paid?[]:[claim],ensureSession:async()=>true,assertCurrent:()=>{},request:async()=>{paid=true;return{data:{status:'paid',mint:'M',wallet:'W',amountLamports:'200000',collections:['source'],payment:{signature:'original',finalized:true,balanceDeltaVerified:true,amount:'200000',walletNetworkFeesLamports:'30000',netClaimLamports:'170000',feeCoverage:'complete-retained-originals'}}};}});
 assert.equal(result.walletFeeSummary.grossLamports,'200000');assert.equal(result.walletFeeSummary.knownNetworkFeesLamports,'30000');assert.equal(result.walletFeeSummary.netLamports,'170000');assert.match(xWalletFeeMessage(result.walletFeeSummary),/gross/);assert.match(xWalletFeeMessage(result.walletFeeSummary),/0\.00003 SOL/);assert.match(xWalletFeeMessage(result.walletFeeSummary),/0\.00017 SOL/);
});

test('X wallet approval for another receiving session reaches no provider or wallet signature',async()=>{let calls=0;const sign=walletClaimSigner({assertWalletSessionCurrent:()=>{},captureWalletSession:()=>({address:'W'}),wallet:{signTransaction:async()=>{calls++;assert.fail('No owner approval for another wallet.');}},showToast:()=>{}},{address:'W'});await assert.rejects(sign([{...phase('reserve','a'),wallet:'OTHER',recipient:'OTHER',feePayer:'OTHER'}]),e=>e.code==='X_WALLET_CLAIM_PENDING');assert.equal(calls,0);});

test('a rejected later X approval retains verified spent fees and the pending summary never invents gross or positive net',async()=>{let calls=0;const wrapped=walletPaying(async()=>({data:{...phase('cycle','b'),knownUserNetworkFeesLamports:'10000'}}),async()=>{calls++;throw Error('Owner declined the next phase.');});let stopped;try{await wrapped(path);}catch(e){stopped=e;}assert.equal(calls,1);assert.equal(stopped.knownUserNetworkFeesLamports,'10000');assert.match(stopped.message,/0\.00001 SOL/);const result=await claimAllXRewards({session:{address:'W'},load:async()=>[{scope:'per-mint-v3',mint:'M',canPrepare:true,amountLamports:'200000'}],ensureSession:async()=>true,assertCurrent:()=>{},request:async()=>{throw stopped;}});assert.equal(result.pending,1);assert.equal(result.walletFeeSummary.pendingNetworkFeesLamports,'10000');assert.equal(result.walletFeeSummary.grossLamports,'0');assert.equal(result.walletFeeSummary.netLamports,null);assert.match(xWalletFeeMessage(result.walletFeeSummary),/already spent on pending claims/);});

test('pending fee metadata from another wallet or malformed decimals never become spent user fees',async()=>{for(const change of[{wallet:'OTHER'},{knownUserNetworkFeesLamports:'-1'},{knownUserNetworkFeesLamports:10000},{knownUserNetworkFeesLamports:'9'.repeat(40)}]){const result=await claimAllXRewards({session:{address:'W'},load:async()=>[{scope:'per-mint-v3',mint:'M',canPrepare:true,amountLamports:'200000'}],ensureSession:async()=>true,assertCurrent:()=>{},request:async()=>({data:{status:'verification-pending',mint:'M',wallet:'W',originalOnly:true,knownUserNetworkFeesLamports:'10000',...change}})});assert.equal(result.pending,1);assert.equal(result.walletFeeSummary,undefined);}});
