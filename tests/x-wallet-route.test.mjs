import test from'node:test';import assert from'node:assert/strict';import{Transaction}from'@solana/web3.js';import{xWalletRouteFixture as fixture}from'./helpers/x-wallet-route-fixture.mjs';

test('actual single X route requests each wallet-paid phase and returns genuine gross/fee-aware payout after original-only restart',async t=>{
 const{f,post,rewardStore}=await fixture(t);let result=await post({}),phases=[];
 for(let round=0;result.status===202&&round<4;round++){
  assert.equal(result.data.mode,'x-recipient-wallet-v1');phases.push(result.data.phase);const tx=Transaction.from(Buffer.from(result.data.transaction,'base64'));assert.equal(String(tx.feePayer),String(f.wallet.publicKey));tx.partialSign(f.wallet);
  result=await post({walletApprovalId:result.data.walletApprovalId,walletSignedTransaction:tx.serialize({requireAllSignatures:false}).toString('base64')});
 }
 assert.deepEqual(phases,['reserve','cycle','payout']);assert.equal(result.status,200);assert.equal(result.data.status,'paid');assert.equal(result.data.payment.grossRewardLamports,'200000');assert.equal(result.data.payment.postFundingWalletNetworkFeesLamports,'30000');
 assert.equal(result.data.payment.feeCoverage,'post-funded-stages-only');assert.equal(result.data.payment.netClaimLamports,null,'Historical funding fees were not fabricated.');assert.equal(f.sends,3);assert.equal(f.signs,3);
 const saved=(await rewardStore.read()).schedules[f.plan.id];assert.equal(saved.status,'paid');const again=await post({});assert.equal(again.status,200);assert.equal(f.sends,3);assert.equal(f.signs,3);
});
test('unresolved legacy authority-paid X rows remain visible and cannot silently become a fresh wallet-paid attempt',async t=>{
 const{f,post,rewardStore}=await fixture(t);await rewardStore.transaction(s=>{s.schedules[f.plan.id]={...structuredClone(f.plan),balanceDeltaVerified:true,feePayerMode:undefined,xClaim:undefined};});
 const response=await post({});assert(response,'The legacy original state must receive an explicit pending answer.');assert.equal(response.status,409);assert.equal(response.data.originalOnly,true);assert.equal(f.signs,0);assert.equal(f.sends,0);
});
