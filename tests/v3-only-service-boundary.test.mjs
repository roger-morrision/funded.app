import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStore} from '../server/store.mjs';
import {createPostgresStore} from '../server/postgres-store.mjs';
import * as rewards from '../server/automatic-rewards.mjs';

const retiredMethods = ['readClaimState', 'updateClaimState', 'readReferralClaimState',
  'updateReferralClaimState', 'readReferralClaimsForWallet', 'readCoinFeeActivity', 'readRouterFeeActivity'];

test('store restart preserves historical originals without exposing retired payment transitions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'v3-only-store-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const path = join(directory, 'store.json'), store = createStore(path, '');
  const originals = {settlements:{original:{grossCreatorFees:1}}, obligations:{original:{amount:'1000000000', xUserId:'owner'}},
    claims:{original:{status:'paid', xUserId:'owner'}}, referralClaims:{original:{status:'verification-pending'}},
    payouts:{original:{cluster:'devnet', status:'paid', obligationId:'original', claimId:'original',
      signature:'original-signature', signedTransaction:'original-wire'}},
    manualReferralPayoutClaims:{original:{nonce:'immutable'}}};
  await store.update(state => Object.assign(state, structuredClone(originals)));
  const restored = createStore(path, '');
  for (const [bucket, original] of Object.entries(originals)) assert.deepEqual((await restored.read())[bucket], original);
  for (const name of retiredMethods) assert.equal(restored[name], undefined, name);
  for (const name of ['readCreatorReceiptPage','readReceiptCandidates','readReceiptBackfillPage'])
    assert.equal(typeof restored[name], 'function', name);
  assert.deepEqual((await restored.readCreatorReceiptPage('owner', 'devnet')).state.payouts, originals.payouts);
  assert.deepEqual((await restored.readCreatorReceiptPage('other', 'devnet')).state.payouts, {});
  assert.deepEqual((await restored.readReceiptBackfillPage('devnet', {bucket:'payouts'})).state.payouts, originals.payouts);
});

test('Postgres public store retains history readers without retired payment transitions', async () => {
  const store = createPostgresStore('postgresql://test:test@127.0.0.1:1/no-connection');
  try {
    for (const name of retiredMethods) assert.equal(store[name], undefined, name);
    for (const name of ['readCreatorReceiptPage','readReceiptCandidates','readReceiptBackfillPage'])
      assert.equal(typeof store[name], 'function', name);
  } finally { await store.close(); }
});

test('reward status cannot instantiate the retired obligation payment worker', () => {
  assert.equal(rewards.createAutomaticRewardWorker, undefined);
  assert.equal(rewards.automaticRewardStatus(new Date('2026-12-15T00:00:00Z'), {}).status, 'unavailable');
});
