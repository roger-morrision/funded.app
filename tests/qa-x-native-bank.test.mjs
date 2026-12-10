import test from'node:test';import assert from'node:assert/strict';
import{qaXNativeFixture}from'./helpers/qa-x-native-fixture.mjs';
import{verifyXPrefundingReceipt}from'../server/x-wallet-prefund-proof.mjs';
import{loadFinalizedV3RewardFunding}from'../server/v3-reward-funding-proof.mjs';
test('synthetic native bank uses real loader and policy/withdrawal codecs for all three exact prefund originals',async t=>{
 t.mock.method(globalThis,'fetch',async()=>assert.fail('No external network'));
 for(const phase of['automation','vault','funding']){const f=qaXNativeFixture(),attempt=f.prepare(phase).sign(),proof=await verifyXPrefundingReceipt({connection:f.connection,context:f.context,attempt,loadFunding:loadFinalizedV3RewardFunding});assert(proof?.finalized);assert.equal(proof.failed,false);assert.equal(proof.feePayer,f.context.wallet);assert.equal(proof.feeLamports,10000);assert.equal(proof.fundingVerified,phase==='funding');if(phase==='funding')assert.equal(proof.funded.amount,'200000');}
});

test('synthetic two-member batch has one shared native funding original for the exact summed amount',async t=>{
 t.mock.method(globalThis,'fetch',async()=>assert.fail('No external network'));
 const f=qaXNativeFixture({count:2});assert.equal(f.context.intent.sources.length,2);assert.equal(f.context.intent.amountLamports,'400000');assert.equal(Object.keys(f.state.v3CreatorRewardFunding).length,2);
 const signatures=[];for(const phase of['automation','vault','funding']){const attempt=f.prepare(phase).sign(),proof=await verifyXPrefundingReceipt({connection:f.connection,context:f.context,attempt,loadFunding:loadFinalizedV3RewardFunding});assert(proof?.finalized&&!proof.failed);assert.equal(proof.feeLamports,10000);signatures.push(proof.signature);if(phase==='funding')assert.equal(proof.funded.amount,'400000');}
 assert.equal(new Set(signatures).size,3);assert.equal(f.balance(f.context.wallet),4000000000-30000);
});
