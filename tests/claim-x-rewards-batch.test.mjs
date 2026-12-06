import test from 'node:test';
import assert from 'node:assert/strict';
import {claimXRewardsBatch} from '../src/features/rewards/claim-x-reward.js';

const session={address:'W'};
const paid={status:'paid',mint:'M',wallet:'W',amountLamports:'30',collections:['a','b'],payment:{signature:'S',finalized:true,balanceDeltaVerified:true,amount:'30'}};
const run=(responses,extra={})=>{
  const calls={n:0,verifying:0,slept:0};
  return {calls,promise:claimXRewardsBatch({session,mint:'M',ensureSession:async()=>true,assertCurrent:()=>{},
    request:async()=>({data:responses[Math.min(calls.n++,responses.length-1)]}),onVerifying:()=>{calls.verifying++;},
    sleep:async()=>{calls.slept++;},...extra})};
};

test('a verifying answer is polled until the payout is reported', async () => {
  const {calls,promise}=run([{status:'verifying',retryable:true},{status:'verifying'},paid]);
  assert.equal((await promise).amountLamports,'30');
  assert.equal(calls.n,3);assert.equal(calls.verifying,2);assert.equal(calls.slept,2);
});

test('polling gives up with a clear message instead of a generic verification error', async () => {
  const {promise}=run([{status:'verifying'}],{maxPolls:2});
  await assert.rejects(promise,/Still verifying/);
});

test('an invalid answer still fails', async () => {
  const {promise}=run([{status:'paid',mint:'X'}]);
  await assert.rejects(promise,/verification is unavailable/);
});

test('progress callbacks report each stage in order and the verification polls', async () => {
  const steps = [], polls = [];
  const session = { address: 'W' };
  const proof = { mint: 'M', wallet: 'W', collections: ['c1', 'c2'], amountLamports: '300',
    status: 'paid', payment: { signature: 'S', finalized: true, balanceDeltaVerified: true, amount: '300' } };
  const answers = [{ data: { status: 'verifying' } }, { data: proof }];
  const result = await claimXRewardsBatch({ session, mint: 'M', ensureSession: async () => true, assertCurrent: () => {},
    request: async () => answers.shift(), onStep: id => steps.push(id), onVerifying: (_, check, total) => polls.push([check, total]),
    sleep: async () => {}, maxPolls: 5 });
  assert.equal(result.payment.signature, 'S');
  assert.deepEqual(steps, ['wallet', 'server', 'finalize']);
  assert.deepEqual(polls, [[1, 5]]);
});
