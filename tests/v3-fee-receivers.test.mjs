import assert from 'node:assert/strict';
import test from 'node:test';
import { v3FeeReceivers } from '../server/v3-fee-receivers.mjs';

const mint = 'MintTest1111111111111111111111111111111111';
const signature = 'SigCollect1111111111111111111111111111111111111111111111111111111111';
const launch = {
  creatorWallet: 'CreatorWallet111111111111111111111111111111',
  feeDistribution: { creatorDirected: { shares: { creatorWalletPercent: 40, holderAirdropPercent: 0, solClaimPercent: 40 }, recipients: { xAccount: '@example' } } },
};
const state = {
  v3Settlements: {
    [signature]: {
      mint, status: 'finalized', collectionSignature: signature,
      allocationPlan: {
        creatorDirected: { xHandle: '@example', xLamports: '400', holderLamports: '0', walletLamports: '400' },
        protocol: { buybackLamports: '100', referralLamports: ['20', '10', '5'], communityLamports: '50', operationsLamports: '200' },
      },
      referralUpline: ['RefOne111111111111111111111111111111111111', null, null],
    },
  },
  v3CreatorWalletPayout: { [signature]: { mint, collectionSignature: signature, status: 'finalized', balanceDeltaVerified: true, amount: '400', signature: 'PayoutSig' } },
  v3CreatorRewardFunding: { [signature]: { mint, collectionSignature: signature, status: 'finalized', balanceDeltaVerified: true, amount: '400', signature: 'FundSig' } },
  v3OperationsPayout: {},
  v3CommunityFunding: {},
  v3BuybackOrders: {},
  v3ReferralPayouts: {},
};
const collections = [{ signature, mint, status: 'collected' }];

test('V3 receivers report allocated and confirmed-paid amounts per receiver', () => {
  const rows = v3FeeReceivers({ collections, state, launch });
  const byId = Object.fromEntries(rows.map(row => [row.id, row]));
  assert.equal(byId.creator.allocatedLamports, '400');
  assert.equal(byId.creator.confirmedPaidLamports, '400');
  assert.equal(byId.creator.withoutConfirmedPayoutLamports, '0');
  assert.equal(byId.x.allocatedLamports, '400');
  assert.equal(byId.x.confirmedPaidLamports, '400');
  assert.equal(byId.x.recipient, '@example');
  assert.equal(byId.operations.allocatedLamports, '200');
  assert.equal(byId.operations.confirmedPaidLamports, '0');
  assert.equal(byId.operations.withoutConfirmedPayoutLamports, '200');
  assert.equal(byId['referral-1'].recipient, 'RefOne111111111111111111111111111111111111');
  assert.equal(byId['referral-1'].confirmedPaidLamports, '0');
});

test('no receivers are reported for collections without a finalized settlement', () => {
  const pending = { ...state, v3Settlements: {} };
  const rows = v3FeeReceivers({ collections, state: pending, launch });
  assert.ok(rows.every(row => row.allocatedLamports === '0' && row.confirmedPaidLamports === '0'));
});

test('unverified funding does not count as paid', () => {
  const unverified = { ...state, v3CreatorRewardFunding: { [signature]: { ...state.v3CreatorRewardFunding[signature], balanceDeltaVerified: false } } };
  const byId = Object.fromEntries(v3FeeReceivers({ collections, state: unverified, launch }).map(row => [row.id, row]));
  assert.equal(byId.x.confirmedPaidLamports, '0');
  assert.equal(byId.x.withoutConfirmedPayoutLamports, '400');
});
