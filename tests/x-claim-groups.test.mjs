import test from 'node:test';
import assert from 'node:assert/strict';
import { groupXClaimsByCoin } from '../src/features/rewards/x-claim-groups.js';

const claim = (id, mint, lamports, extra = {}) => ({ id, mint, amountLamports: String(lamports), amountSol: null, canPrepare: true, status: 'ready', ...extra });

test('each coin is one row with its summed unclaimed amount', () => {
  const rows = groupXClaimsByCoin([claim('a', 'M1', 255016), claim('b', 'M1', 234753), claim('c', 'M2', 44445)]);
  assert.equal(rows.length, 2);
  const m1 = rows.find(row => row.mint === 'M1');
  assert.equal(m1.amountLamports, '489769');
  assert.equal(m1.amountSol, '0.000489769');
  assert.equal(m1.canPrepare, true);
  assert.equal(m1.receiptVerified, false);
  assert.equal(m1.claimedSol, '0.000000000');
});

test('a coin shows what it has already claimed next to what is unclaimed', () => {
  const rows = groupXClaimsByCoin([claim('p1', 'M1', 100, { receiptVerified: true }), claim('p2', 'M1', 50, { receiptVerified: true }), claim('r', 'M1', 200)]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].claimedSol, '0.000000150');
  assert.equal(rows[0].amountSol, '0.000000200');
  assert.equal(rows[0].id, 'r');
});

test('a coin with only paid rewards is one claimed row sorted after claimable coins', () => {
  const rows = groupXClaimsByCoin([
    claim('p1', 'M1', 100, { receiptVerified: true, paidAt: '2026-12-05T10:00:00Z', payoutSignature: 'old' }),
    claim('p2', 'M1', 50, { receiptVerified: true, paidAt: '2026-12-06T10:00:00Z', payoutSignature: 'new' }),
    claim('r', 'M2', 9)]);
  assert.deepEqual(rows.map(row => row.mint), ['M2', 'M1']);
  const paid = rows[1];
  assert.equal(paid.receiptVerified, true);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.amountSol, '0.000000150');
  assert.equal(paid.payoutSignature, 'new');
});

test('rewards still being funded are unclaimed but not claimable until a ready reward exists', () => {
  const waiting = groupXClaimsByCoin([claim('w', 'M1', 300, { canPrepare: false, status: 'pending' })])[0];
  assert.equal(waiting.canPrepare, false);
  assert.equal(waiting.amountSol, '0.000000300');
  const mixed = groupXClaimsByCoin([claim('r', 'M1', 200), claim('w', 'M1', 300, { canPrepare: false })])[0];
  assert.equal(mixed.canPrepare, true);
  assert.equal(mixed.amountSol, '0.000000500');
  assert.equal(mixed.pendingSol, '0.000000300');
});
