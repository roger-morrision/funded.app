import test from 'node:test';
import assert from 'node:assert/strict';
import {Transaction} from '@solana/web3.js';
import {executeXWalletPrefunding} from '../server/x-wallet-prefund.mjs';
import {createXWalletRewardTransport} from '../server/x-wallet-reward-transport.mjs';
import {xWalletStageTransaction,verifyXWalletReceipt} from '../server/x-wallet-reward-proof.mjs';
import {xWalletChainFixture} from './helpers/x-wallet-chain-fixture.mjs';
const denied=/generation|owned|source|permit/i;

test('X prefunding generation admission precedes source reads context approval renewal and setup acquisition',async()=>{
 let reads=0,renewed=0,signs=0;const fail=()=>assert.fail('No native work before generation admission.');
 const result=await executeXWalletPrefunding({generation:{financialAdmission:true,requireSource:fail},store:{read:async()=>{reads++;throw Error('Unexpected source read');},update:fail},connection:new Proxy({},{get:fail}),authority:{get publicKey(){signs++;throw Error('Unexpected signer');}},mint:'untrusted-source',sources:[],wallet:'wallet',launch:{},expiresAt:Date.now()+10000,verifyReadiness:fail,loadFunding:fail,renewExpiredApproval:async()=>{renewed++;}});
 assert.equal(result.status,503);assert.equal(reads,0);assert.equal(signs,0);assert.equal(renewed,0);
});

test('X phase transport validates private generation before approval acquisition saved-original recovery or metadata mutation',async()=>{
 for(const action of ['send','reconcile','reconcileAll','commit']){
  const f=xWalletChainFixture();let writes=0,reads=0,approvals=0;
  const store={read:async()=>{reads++;throw Error('Unexpected X read');},transaction:async()=>{writes++;throw Error('Unexpected X write');}};
  const transport=createXWalletRewardTransport({generation:{requireSource:()=>assert.fail()},applicationStore:store,connection:f.connection,store,plan:f.plan,context:f.context,authority:f.signer,assertCurrent:async()=>{},requestApproval:async()=>{approvals++;}});
  const invoke=action==='send'?()=>transport.send(xWalletStageTransaction({plan:f.plan,context:f.context,phase:'payout'})):action==='reconcile'?()=>transport.reconcile('payout'):action==='reconcileAll'?()=>transport.reconcileAll():()=>transport.commitVerifiedPhaseMetadata('payout',()=>assert.fail());
  await assert.rejects(invoke(),denied,action);assert.equal(writes,0,action);assert.equal(reads,0,action);assert.equal(approvals,0,action);assert.equal(f.signs,0);assert.equal(f.sends,0);assert.equal(f.latest,0);
 }
});

test('pure historical X receipt proof remains observational and grants no source admission',async()=>{
 const f=xWalletChainFixture();await assert.rejects(verifyXWalletReceipt({connection:f.connection,plan:f.plan,context:f.context,attempt:{}}),error=>error.code==='ERR_ASSERTION'&&!/generation/i.test(error.message));assert.equal(f.signs,0);assert.equal(f.sends,0);assert.equal(typeof Transaction.from,'function');
});
