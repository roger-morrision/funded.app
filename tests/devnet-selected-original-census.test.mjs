import test from 'node:test';
import assert from 'node:assert/strict';
const api = await import('../scripts/devnet-e2e/selected-original-census.mjs').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {};
  throw error;
});
const mint = 'BkLnJSsxPGhmbuXhKwtqhQ1C9Chwcp3Abe6hanRgWjuB';
const other = 'Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6';
const approved = () => ({ state: 'wallet-approved', walletSignedTransaction: 'PRIVATE_WIRE',
  request: { blockhash: 'EXPIRED_BLOCKHASH', lastValidBlockHeight: 518885613 }, walletApprovalId: 'PRIVATE_APPROVAL' });
function census(pg = {}, reward = { version: 2, schedules: {} }) {
  assert.equal(typeof api.selectedOriginalCensus, 'function');
  return api.selectedOriginalCensus({ cluster: 'devnet', mints: [mint], pg, reward });
}
test('actual expired funding shape retains nested approval under an unsigned outer label', () => {
  const pg = { v3CreatorRewardFunding: { sensitiveKey: { mint, status: 'awaiting-wallet-signature',
    xWalletPreFunding: { context: { intent: { mint } }, attempts: { funding: approved() } } } } };
  const before = JSON.stringify(pg), result = census(pg);
  const nested = result.records.find(row => row.journal === 'xWalletPreFunding.attempts');
  assert(nested); assert.equal(nested.classification, 'wallet-approved');
  assert.equal(nested.walletApprovalRecorded, true); assert.equal(nested.fullWireRecorded, false);
  assert.equal(nested.verificationMarkersRecorded, false); assert.equal(nested.unresolved, true);
  assert.equal(nested.pendingRecorded, true);
  assert.equal(nested.outerStatus, 'awaiting-wallet-signature');
  assert.equal(result.records.find(row => row.journal === 'row').classification, 'unsigned-wallet-prompt');
  assert.equal(result.nativeVerificationPerformed, false); assert.equal(JSON.stringify(pg), before);
  for (const secret of ['sensitiveKey', 'PRIVATE_WIRE', 'EXPIRED_BLOCKHASH', 'PRIVATE_APPROVAL']) assert(!JSON.stringify(result).includes(secret));
});
test('nested unresolved attempts survive terminal outer states and unrelated mint rows are excluded', () => {
  const result = census({ v3CreatorRewardFunding: { a: { mint, status: 'finalized', xWalletPreFunding: { attempts: { funding: approved() } } },
    b: { mint: other, status: 'signed', transactionBase64: 'OTHER_SECRET' } } },
  { version: 2, schedules: { a: { mint, status: 'paid', xWalletAttempts: { payout: { state: 'signed', signature: 'sig', transactionBase64: 'FULL_WIRE' } } },
    b: { mint: other, xWalletAttempts: { payout: approved() } } } });
  assert.equal(result.records.length, 2);
  assert.equal(result.records.filter(row => row.unresolved).length, 2);
  assert.equal(result.records.find(row => row.store === 'FILE').fullWireRecorded, true);
});
test('matching-looking and mismatched verification markers never clear native reconciliation', () => {
  const result = census({}, { version: 2, schedules: { a: { mint, xWalletAttempts: {
    payout: { state: 'verified', signature: 'sig', transactionBase64: 'FULL_WIRE', contextHash: 'PRIVATE_CONTEXT',
      proofHash: 'PRIVATE_PROOF_HASH', proof: { signature: 'sig', contextHash: 'PRIVATE_CONTEXT', phase: 'payout',
        finalized: true, failed: false, balanceDeltaVerified: true } },
    cycle: { state: 'verified', signature: 'sig', transactionBase64: 'FULL_WIRE',
      proof: { signature: 'DIFFERENT_PRIVATE_SIGNATURE', finalized: true, failed: false, balanceDeltaVerified: true } },
    reserve: { state: 'verified', transactionBase64: 'FULL_WIRE' }
  } } } });
  for (const phase of ['payout', 'cycle']) {
    const row = result.records.find(row => row.phase === phase);
    assert.equal(row.unresolved, true);
    assert.equal(row.classification, 'verification-recorded-unchecked');
    assert.equal(row.verificationMarkersRecorded, true);
    assert.equal(row.pendingRecorded, false);
    assert(!('nativeVerificationRecorded' in row));
  }
  assert.equal(result.records.find(row => row.phase === 'reserve').classification, 'verification-unproven');
  assert.equal(result.records.find(row => row.phase === 'reserve').unresolved, true);
  assert.equal(result.records.find(row => row.phase === 'reserve').verificationMarkersRecorded, false);
  assert.equal(result.nativeVerificationPerformed, false);
  for (const secret of ['FULL_WIRE', 'PRIVATE_CONTEXT', 'PRIVATE_PROOF_HASH', 'DIFFERENT_PRIVATE_SIGNATURE'])
    assert(!JSON.stringify(result).includes(secret));
});

test('producer state aliases preserve unsigned drafts and original blockers', () => {
  for (const field of ['state', 'status']) {
    for (const state of ['awaiting-wallet', 'awaiting-wallet-signature']) {
      const result = census({ v3CreatorRewardFunding: { a: { mint, [field]: state,
        xWalletPreFunding: { attempts: { funding: { [field]: state, request: { transaction: 'UNSIGNED_PRIVATE_DRAFT' } } } } } } });
      assert.equal(result.records.length, 2);
      for (const row of result.records) {
        assert.equal(row.status, state);
        assert.equal(row.classification, 'unsigned-wallet-prompt');
        assert.equal(row.unresolved, false);
        assert.equal(row.pendingRecorded, true);
      }
      assert(!JSON.stringify(result).includes('UNSIGNED_PRIVATE_DRAFT'));
    }
    for (const state of ['signed-unverified', 'finalized-failed']) {
      const result = census({}, { version: 2, schedules: { a: { mint,
        xWalletAttempts: { payout: { [field]: state, transactionBase64: 'FULL_WIRE', signature: 'sig' } } } } });
      assert.equal(result.records[0].status, state);
      assert.equal(result.records[0].unresolved, true);
      assert.equal(result.records[0].pendingRecorded, state === 'signed-unverified');
    }
  }
});

test('historical finalized wires are retained without claiming a pending state', () => {
  const result = census({ v3BuybackOrders: { a: { mint, status: 'finalized', signedTransaction: 'FULL_WIRE', signature: 'sig' } } });
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].pendingRecorded, false);
  assert.equal(result.records[0].unresolved, true);
  assert.equal(result.records[0].classification, 'full-wire-recorded');
});

test('unsigned refused drafts need no financial reconciliation but retained markers still do', () => {
  const result = census({ v3CreatorRewardFunding: { a: { mint, status: 'unsigned-refused',
    xWalletPreFunding: { attempts: { funding: { state: 'unsigned-refused' },
      automation: { state: 'unsigned-refused', walletSignedTransaction: 'PRIVATE_WIRE' } } } } } });
  assert.equal(result.records.length, 2);
  const unsigned = result.records.find(row => row.phase === 'funding');
  assert.equal(unsigned.classification, 'unsigned-refused');
  assert.equal(unsigned.unresolved, false);
  assert.equal(unsigned.pendingRecorded, false);
  const retained = result.records.find(row => row.phase === 'automation');
  assert.equal(retained.classification, 'wallet-approved');
  assert.equal(retained.unresolved, true);
});
test('Mainnet and malformed selected attempts refuse with redacted errors', () => {
  assert.equal(typeof api.selectedOriginalCensus, 'function');
  assert.throws(() => api.selectedOriginalCensus({ cluster: 'mainnet-beta', mints: [mint] }), /Devnet/);
  for (const attempts of [null, [], 'PRIVATE_WIRE', { funding: null }, { funding: {} }, { funding: { state: 1 } },
    { funding: { state: 'wallet-approved', walletSignedTransaction: 3 } }]) {
    assert.throws(() => census({ v3CreatorRewardFunding: { a: { mint, xWalletPreFunding: { attempts } } } }), error => !error.message.includes('PRIVATE_WIRE'));
  }
  assert.throws(() => census({}, { version: 2, schedules: { a: { mint, xWalletAttempts: null } } }));
});
test('a known signature under an unsigned prompt is still an unresolved recorded original', () => {
  const result = census({ v3CreatorRewardFunding: { a: { mint, status: 'awaiting-wallet-signature', signature: 'PRIVATE_SIGNATURE' } } });
  assert.equal(result.records[0].classification, 'signature-recorded');
  assert.equal(result.records[0].unresolved, true);
  assert(!JSON.stringify(result).includes('PRIVATE_SIGNATURE'));
});
test('fixed input and output bounds refuse instead of truncating', () => {
  const rows = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [i, { mint, status: 'awaiting-wallet-signature' }]));
  assert.throws(() => census({ v3CreatorRewardFunding: rows }), /bound/i);
  const unrelated = Object.fromEntries(Array.from({ length: 20001 }, (_, i) => [i, { mint: other }]));
  assert.throws(() => census({ v3CreatorRewardFunding: unrelated }), /bound/i);
  const attempts = Object.fromEntries(Array.from({ length: 129 }, (_, i) => [i, approved()]));
  assert.throws(() => census({ v3CreatorRewardFunding: { a: { mint, xWalletPreFunding: { attempts } } } }), /bound/i);
});
