import test from 'node:test';
import assert from 'node:assert/strict';
import { selectFinalizedRecords, assertHistoricalXBinding, main } from '../scripts/verify-devnet-remaining-financial-receipts.mjs';

test('sample selects newest finalized receipts and reports pending without accepting them', () => {
  const selection = selectFinalizedRecords({ older: { status: 'finalized', slot: 1 },
    submitted: { status: 'verification-pending', slot: 99 }, newer: { status: 'finalized', slot: 2 } }, 1);
  assert.deepEqual(selection.selected.map(([key]) => key), ['newer']);
  assert.equal(selection.finalizedCount, 2);
  assert.deepEqual(selection.pending, [{ key: 'submitted', status: 'verification-pending' }]);
  assert.throws(() => selectFinalizedRecords({}, 0));
});

test('historical X acceptance binds proof to stored signature, amount and derived receipt identity', () => {
  const input = { schedule: { cycle: 'cycle', manifest: { leaves: [{ recipient: 'wallet', amount: '10' }] } },
    recipient: 'wallet', payment: { status: 'paid', finalized: true, balanceDeltaVerified: true, amount: '10', payment: 'pda', signature: 'sig' },
    addresses: { cycle: 'cycle', payment: 'pda' }, proof: { signature: 'sig', amount: '10', amountReceived: '10', balanceDeltaVerified: true } };
  assertHistoricalXBinding(input);
  for (const change of [{ signature: 'other' }, { amount: '9' }, { amountReceived: '9' }, { balanceDeltaVerified: false }])
    assert.throws(() => assertHistoricalXBinding({ ...input, proof: { ...input.proof, ...change } }));
  assert.throws(() => assertHistoricalXBinding({ ...input, addresses: { ...input.addresses, payment: 'other' } }));
});

test('CLI refuses missing output and wrong network before opening connections', async () => {
  await assert.rejects(main([], {}), /output/);
  await assert.rejects(main(['--output', 'unused.json'], { SOLANA_CLUSTER: 'mainnet-beta' }), /devnet/);
  await assert.rejects(main(['--output', 'ledger.json'], { SOLANA_CLUSTER: 'devnet', AUTOMATIC_REWARD_STORE_PATH: 'ledger.json' }), /overwrite/);
});
