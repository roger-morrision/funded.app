import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { APPROVED_PROTOCOL_FEE_SPLIT } from '../distribution-policy.js';
import { createTradeReferralPolicy, allocateTradeReferralFee } from '../app-trade-referrals.js';

const wallet = () => Keypair.generate().publicKey.toBase58();
const trader = wallet(), upline = [wallet(), wallet(), wallet()];

test('app fee commissions use the exact effective creator-fee percentages', () => {
  const policy = createTradeReferralPolicy(APPROVED_PROTOCOL_FEE_SPLIT);
  assert.deepEqual(policy, { version: 'app-trade-referrals-v1', denominator: '10000000', levelUnits: ['60000', '25000', '15000'] });
  const allocation = allocateTradeReferralFee({ feeRaw: '1000000000', trader, upline, policy });
  assert.deepEqual(allocation.levels.map(row => row.amountRaw), ['6000000', '2500000', '1500000']);
  assert.equal(allocation.referralRaw, '10000000');
  assert.equal(allocation.treasuryRaw, '990000000');
  assert.equal(allocation.feeRaw, '1000000000');
});

test('missing levels and raw-unit dust remain in treasury without redistributing rewards', () => {
  const policy = createTradeReferralPolicy(APPROVED_PROTOCOL_FEE_SPLIT);
  const one = allocateTradeReferralFee({ feeRaw: '1000000', trader, upline: upline.slice(0, 1), policy });
  assert.equal(one.referralRaw, '6000'); assert.equal(one.treasuryRaw, '994000');
  const tiny = allocateTradeReferralFee({ feeRaw: '1', trader, upline, policy });
  assert.equal(tiny.referralRaw, '0'); assert.equal(tiny.treasuryRaw, '1');
  assert.deepEqual(tiny.levels.map(row => row.amountRaw), ['0', '0', '0']);
  const none = allocateTradeReferralFee({ feeRaw: '12345', trader, upline: [], policy });
  assert.equal(none.treasuryRaw, '12345'); assert.deepEqual(none.levels, []);
});

test('large SOL or token raw amounts stay exact and conserved', () => {
  const policy = createTradeReferralPolicy(APPROVED_PROTOCOL_FEE_SPLIT);
  const result = allocateTradeReferralFee({ feeRaw: '18446744073709551615', trader, upline, policy });
  assert.equal(BigInt(result.treasuryRaw) + BigInt(result.referralRaw), 18446744073709551615n);
  assert.equal(result.levels.reduce((sum, row) => sum + BigInt(row.amountRaw), 0n), BigInt(result.referralRaw));
});

test('malformed amounts, inconsistent policies and self/cyclic uplines fail closed', () => {
  const policy = createTradeReferralPolicy(APPROVED_PROTOCOL_FEE_SPLIT);
  for (const feeRaw of ['-1', '1.5', '01', '1e9', '18446744073709551616'])
    assert.throws(() => allocateTradeReferralFee({ feeRaw, trader, upline, policy }));
  for (const invalid of [[trader], [upline[0], upline[0]], [...upline, wallet()], ['11111111111111111111111111111111']])
    assert.throws(() => allocateTradeReferralFee({ feeRaw: '1000', trader, upline: invalid, policy }));
  for (const invalid of [{ ...policy, denominator: '1' }, { ...policy, levelUnits: ['99999999', '1', '1'] },
    { ...policy, levelUnits: ['1.5', '2', '3'] }, { ...policy, version: 'unknown' }])
    assert.throws(() => allocateTradeReferralFee({ feeRaw: '1000', trader, upline, policy: invalid }));
});
