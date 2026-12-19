import test from 'node:test';
import assert from 'node:assert/strict';
import { recipientClaim } from '../scripts/devnet-e2e/recipient-claim.mjs';
import { FlowScheduledError } from '../scripts/devnet-e2e/flow.mjs';

const identity = { mint:'Mint1111', collectionSignature:'Collection1111', recipient:'Recipient1111', level:1 };
const finalized = { ...identity, status:'finalized', signature:'Paid1111', amount:'5000', balanceDeltaVerified:true };
const verifying = { status:'verifying', retryable:true, message:'Verifying every collection on-chain.' };

function harness(responses, { timeoutMs = 60_000 } = {}) {
  let clock = 0;
  const posts = [];
  const ctx = {
    env:{ FUNDED_E2E_POLL_TIMEOUT_MS:String(timeoutMs), FUNDED_E2E_POLL_INTERVAL_MS:'1000' },
    now:() => clock,
    sleep:async ms => { clock += ms; },
    api:{ post:async (path, body) => { posts.push(body); return responses.shift() ?? responses.last; } },
  };
  return { ctx, posts };
}

test('polls the same claim while the detached job answers a bare verifying', async () => {
  const responses = [{ status:202, data:verifying }, { status:202, data:verifying },
    { status:200, data:finalized }, { status:200, data:finalized }];
  const { ctx, posts } = harness(responses);
  const proof = await recipientClaim(ctx, { path:'/claim', wallet:null, cookie:'c', identity });
  assert.equal(proof.signature, 'Paid1111');
  assert.equal(posts.length, 4);
  assert(posts.every(body => Object.keys(body).length === 0), 'polling never sends a new approval');
});

test('a verifying answer that outlasts the poll deadline is scheduled, not failed', async () => {
  const responses = [];
  responses.last = { status:202, data:verifying };
  const { ctx } = harness(responses, { timeoutMs:5_000 });
  await assert.rejects(recipientClaim(ctx, { path:'/claim', wallet:null, cookie:'c', identity }),
    error => error instanceof FlowScheduledError && /remains unavailable/.test(error.message));
});

test('a 202 that names a different payment still fails the identity check', async () => {
  const responses = [{ status:202, data:{ ...finalized, status:'verification-pending', recipient:'Other1111' } }];
  const { ctx } = harness(responses);
  await assert.rejects(recipientClaim(ctx, { path:'/claim', wallet:null, cookie:'c', identity }),
    /identity differs/);
});
