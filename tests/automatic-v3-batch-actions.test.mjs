import test from 'node:test';
import assert from 'node:assert/strict';
import {batchedAutomaticV3Actions} from '../server/automatic-v3-batch-actions.mjs';

const sig=n=>String.fromCharCode(64+n).repeat(64).replace(/[@-Z]/g,c=>c==='@'?'1':c.toLowerCase());
const settled=(mint,n,creatorDirected={holderLamports:'10',xLamports:'0'})=>({mint,status:'finalized',cluster:'devnet',
  allocationPlan:{status:'allocated-not-funded',cluster:'devnet',creatorDirected,protocol:{communityLamports:'5',operationsLamports:'7'}}});
const stateOf=(sources,extra={})=>({launches:{M:{onchainVerified:true,cluster:'devnet'},N:{onchainVerified:true,cluster:'devnet'}},
  v3Settlements:sources,...extra});

test('one settlement keeps the single-collection actions', () => {
  const out=batchedAutomaticV3Actions(stateOf({[sig(1)]:settled('M')}));
  assert.equal(out.length,3);
  assert.ok(out.every(a=>a.collectionSignature===sig(1)&&!a.collectionSignatures));
});

test('several settlements of one token become one action per category', () => {
  const out=batchedAutomaticV3Actions(stateOf({[sig(2)]:settled('M'),[sig(1)]:settled('M'),[sig(3)]:settled('N')}));
  const batches=out.filter(a=>a.collectionSignatures);
  assert.deepEqual(batches.map(a=>a.action).sort(),['community-funding','holder-reward-funding','operations-payout']);
  for(const a of batches){assert.equal(a.mint,'M');assert.deepEqual(a.collectionSignatures,[sig(1),sig(2)]);}
  assert.equal(out.filter(a=>a.mint==='N'&&a.collectionSignature===sig(3)).length,3);
});

test('already funded sources are left out of a batch', () => {
  const out=batchedAutomaticV3Actions(stateOf({[sig(1)]:settled('M'),[sig(2)]:settled('M'),[sig(3)]:settled('M')},
    {v3CommunityFunding:{[sig(1)]:{status:'finalized'}}}));
  const community=out.find(a=>a.action==='community-funding');
  assert.deepEqual(community.collectionSignatures,[sig(2),sig(3)]);
});

test('an interrupted batch is re-queued with its exact members', () => {
  const batch={withdrawalId:'a'.repeat(64),totalAmount:'10',sources:[{source:sig(2),amount:'5'},{source:sig(1),amount:'5'}]};
  const state=stateOf({[sig(1)]:settled('M'),[sig(2)]:settled('M'),[sig(3)]:settled('M')},
    {v3CommunityFunding:{[sig(1)]:{status:'verification-pending',mint:'M',batch},[sig(2)]:{status:'verification-pending',mint:'M',batch}}});
  const community=batchedAutomaticV3Actions(state).filter(a=>a.action==='community-funding');
  assert.equal(community.length,1);
  assert.deepEqual(community[0].collectionSignatures,[sig(1),sig(2)]);
});

test('a batch is capped and a leftover single goes out alone', () => {
  const rows={};for(let i=1;i<=11;i++)rows[sig(i)]=settled('M');
  const community=batchedAutomaticV3Actions(stateOf(rows)).filter(a=>a.action==='community-funding');
  assert.equal(community.length,2);
  assert.equal(community[0].collectionSignatures.length,10);
  assert.ok(community[1].collectionSignature&&!community[1].collectionSignatures);
});
