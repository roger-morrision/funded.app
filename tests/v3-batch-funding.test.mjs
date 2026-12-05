import test from 'node:test';
import assert from 'node:assert/strict';
import {batchWithdrawalId,validBatchRow,loadRowFunding,MAX_RECIPIENT_BATCH} from '../server/v3-batch-funding.mjs';

const batch=()=>({withdrawalId:batchWithdrawalId('creator-wallet',['s1','s2']).toString('hex'),totalAmount:'30',
  sources:[{source:'a',amount:'10'},{source:'b',amount:'20'}]});

test('batch withdrawal id ignores member order and is separate per payout kind', () => {
  assert.equal(batchWithdrawalId('creator-wallet',['s2','s1']).toString('hex'),batchWithdrawalId('creator-wallet',['s1','s2']).toString('hex'));
  assert.notEqual(batchWithdrawalId('referral-1',['s1','s2']).toString('hex'),batchWithdrawalId('creator-wallet',['s1','s2']).toString('hex'));
  assert.ok(MAX_RECIPIENT_BATCH>=2);
});

test('a batch row must list itself, match its own amount and sum to the total', () => {
  assert.equal(validBatchRow({amount:'10',batch:batch()},'a'),true);
  assert.equal(validBatchRow({amount:'11',batch:batch()},'a'),false);
  assert.equal(validBatchRow({amount:'10',batch:batch()},'z'),false);
  assert.equal(validBatchRow({amount:'10',batch:{...batch(),totalAmount:'31'}},'a'),false);
  assert.equal(validBatchRow({amount:'10',batch:{...batch(),sources:[{source:'a',amount:'10'}],totalAmount:'10'}},'a'),false);
  assert.equal(validBatchRow({amount:'10'},'a'),false);
});

test('single rows load their own proof untouched', async () => {
  const params={amount:7n,withdrawalId:Buffer.alloc(32,1)};
  const proof=await loadRowFunding(async input=>({amount:String(input.amount),got:input}),{},params,'a');
  assert.equal(proof.amount,'7');
});

test('batched rows verify the combined withdrawal and report their own share', async () => {
  let seen;
  const proof=await loadRowFunding(async input=>{seen=input;return {amount:String(input.amount),signature:'sig'};},
    {amount:'10',batch:batch()},{amount:10n,withdrawalId:Buffer.alloc(32,1)},'a');
  assert.equal(seen.amount,30n);
  assert.equal(seen.withdrawalId.toString('hex'),batch().withdrawalId);
  assert.equal(proof.amount,'10');
  assert.equal(proof.batchTotalAmount,'30');
});

test('a batched row whose chain proof differs from the recorded total is rejected', async () => {
  const row={amount:'10',batch:batch()};
  assert.equal(await loadRowFunding(async()=>({amount:'29'}),row,{amount:10n},'a'),null);
  assert.equal(await loadRowFunding(async()=>null,row,{amount:10n},'a'),null);
  assert.equal(await loadRowFunding(async()=>({amount:'30'}),{amount:'10',batch:{...batch(),totalAmount:'31'}},{amount:10n},'a'),null);
});

test('X funding batch is reachable only through the internal instance', async () => {
  const { createV3RecipientBatchRoutes } = await import('../server/routes/v3-recipient-batch-claims.mjs');
  const mk = internalX => createV3RecipientBatchRoutes({ internalX, respond:() => {}, store:{}, solanaCluster:'devnet' });
  const call = (handler, path) => handler({ method:'POST', headers:{} }, {}, new URL(`http://internal${path}`));
  const mint = 'So11111111111111111111111111111111111111112';
  assert.equal(await call(mk(false), `/api/tokens/${mint}/v3-x-funding-batch`), false);
  assert.equal(await call(mk(true), `/api/tokens/${mint}/v3-creator-wallet-claim-batch`), false);
  assert.equal(await call(mk(true), `/api/tokens/${mint}/v3-referral-claim-batch/1`), false);
});

test('a holder-reward batch row proves the whole total as the holder share', async () => {
  const row={amount:'4',batch:{withdrawalId:'b'.repeat(64),totalAmount:'10',sources:[{source:'S1',amount:'4'},{source:'S2',amount:'6'}]}};
  let seen;
  const proof=await loadRowFunding(async params=>{seen=params;return {amount:String(params.amount)};},row,
    {amount:'4',holderAmount:4n,beneficiary:1},'S1');
  assert.equal(seen.amount,10n);assert.equal(seen.holderAmount,10n);
  assert.equal(proof.amount,'4');assert.equal(proof.batchTotalAmount,'10');
});

test('a non-holder batch row keeps a zero holder amount', async () => {
  const row={amount:'4',batch:{withdrawalId:'b'.repeat(64),totalAmount:'10',sources:[{source:'S1',amount:'4'},{source:'S2',amount:'6'}]}};
  let seen;
  await loadRowFunding(async params=>{seen=params;return {amount:String(params.amount)};},row,{amount:'4',holderAmount:0n},'S1');
  assert.equal(seen.holderAmount,0n);
});
