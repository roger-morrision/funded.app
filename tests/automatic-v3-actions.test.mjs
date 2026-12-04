import test from 'node:test';
import assert from 'node:assert/strict';
import {automaticV3Actions} from '../server/automatic-v3-actions.mjs';

const stateWith=(creatorDirected,extra={})=>({launches:{M:{onchainVerified:true,cluster:'devnet'}},
  v3Settlements:{S:{mint:'M',status:'finalized',cluster:'devnet',allocationPlan:{status:'allocated-not-funded',cluster:'devnet',
    creatorDirected,protocol:{communityLamports:'5',operationsLamports:'7'}}}},...extra});
const actions=state=>automaticV3Actions(state).map(a=>a.action);

test('holder funding is automatic and the X share is never funded by a settlement', () => {
  assert.deepEqual(actions(stateWith({holderLamports:'10',xLamports:'20'})),
    ['holder-reward-funding','community-funding','operations-payout']);
});

test('a settlement with no X share funds only the holder share', () => {
  assert.deepEqual(actions(stateWith({holderLamports:'10',xLamports:'0'})),
    ['holder-reward-funding','community-funding','operations-payout']);
});

test('no holder share means no holder funding action', () => {
  assert.deepEqual(actions(stateWith({holderLamports:'0',xLamports:'20'})),['community-funding','operations-payout']);
});

test('a recorded holder funding is not queued again', () => {
  const state=stateWith({holderLamports:'10',xLamports:'20'},{v3HolderRewardFunding:{S:{status:'finalized'}}});
  assert.deepEqual(actions(state),['community-funding','operations-payout']);
});

test('an older combined holder+X funding already covers the holder share', () => {
  const state=stateWith({holderLamports:'10',xLamports:'20'},{v3CreatorRewardFunding:{S:{status:'finalized',amount:'30'}}});
  assert.deepEqual(actions(state),['community-funding','operations-payout']);
});

test('an X-only funding record does not cover the holder share', () => {
  const state=stateWith({holderLamports:'10',xLamports:'20'},{v3CreatorRewardFunding:{S:{status:'finalized',amount:'20',holderAmount:'0'}}});
  assert.deepEqual(actions(state),['holder-reward-funding','community-funding','operations-payout']);
});
