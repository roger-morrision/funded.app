import test from 'node:test';
import assert from 'node:assert/strict';
import {automaticV3Actions} from '../server/automatic-v3-actions.mjs';

test('automatic disbursement leaves the X/holder reward funding to the X claim', () => {
  const state={launches:{M:{onchainVerified:true,cluster:'devnet'}},
    v3Settlements:{S:{mint:'M',status:'finalized',cluster:'devnet',allocationPlan:{status:'allocated-not-funded',cluster:'devnet',
      creatorDirected:{holderLamports:'10',xLamports:'20'},protocol:{communityLamports:'5',operationsLamports:'7'}}}}};
  const actions=automaticV3Actions(state).map(a=>a.action);
  assert.deepEqual(actions,['community-funding','operations-payout']);
});

test('a settlement with no X share still funds the holder reward automatically', () => {
  const state={launches:{M:{onchainVerified:true,cluster:'devnet'}},
    v3Settlements:{S:{mint:'M',status:'finalized',cluster:'devnet',allocationPlan:{status:'allocated-not-funded',cluster:'devnet',
      creatorDirected:{holderLamports:'10',xLamports:'0'},protocol:{communityLamports:'5',operationsLamports:'7'}}}}};
  assert.deepEqual(automaticV3Actions(state).map(a=>a.action),['creator-reward-funding','community-funding','operations-payout']);
});
