import test from 'node:test';
import assert from 'node:assert/strict';
import { groupUnpaidXClaims } from '../src/features/rewards/x-claim-groups.js';

const claim = (id, mint, lamports, extra = {}) => ({ id, mint, amountLamports: String(lamports), amountSol: null, canPrepare: true, ...extra });

test('unpaid claims of one token become a single row with the summed amount', () => {
  const rows = groupUnpaidXClaims([claim('a', 'M1', 255016), claim('b', 'M1', 234753), claim('c', 'M2', 44445)]);
  assert.equal(rows.length, 2);
  const m1 = rows.find(row => row.mint === 'M1');
  assert.equal(m1.rewardCount, 2);
  assert.equal(m1.amountLamports, '489769');
  assert.equal(m1.amountSol, '0.000489769');
  assert.equal(rows.find(row => row.mint === 'M2').rewardCount, 1);
});

test('paid claims stay separate and sort after unpaid rows; pending and ready do not merge', () => {
  const rows = groupUnpaidXClaims([
    claim('p', 'M1', 100, { receiptVerified: true }), claim('r', 'M1', 200), claim('w', 'M1', 300, { canPrepare: false })]);
  assert.deepEqual(rows.map(row => row.id), ['r', 'w', 'p']);
});

test('unpaid rows carry the amount the same token has already paid', () => {
  const rows = groupUnpaidXClaims([claim('p1', 'M1', 100, { receiptVerified: true }), claim('p2', 'M1', 50, { receiptVerified: true }),
    claim('r', 'M1', 200), claim('o', 'M2', 7)]);
  assert.equal(rows.find(row => row.id === 'r').claimedLamports, '150');
  assert.equal(rows.find(row => row.id === 'r').claimedSol, '0.000000150');
  assert.equal(rows.find(row => row.id === 'o').claimedSol, '0.000000000');
});
