import assert from 'node:assert/strict';
import { PublicKey } from '@solana/web3.js';
import { rewardAddresses } from '../../server/automatic-reward-chain.mjs';
import { parseCycleFields } from '../../server/reward-account-codec.mjs';
import { bitmapPaid } from '../../server/reward-rent.mjs';
import { rewardPayoutProof } from '../../server/reward-payout-evidence.mjs';
import { dailyPaymentCandidates, dailyPaymentHistory } from '../../server/daily-bonus-payment-history.mjs';

export function assertPaidManifestCoverage(record) {
  const leaves = record.manifest?.leaves;
  assert(leaves?.length > 0, 'Paid record has no immutable manifest.');
  assert.equal(new Set(leaves.map(leaf => leaf.recipient)).size, leaves.length, 'Duplicate manifest recipient.');
  assert.equal(leaves.reduce((sum, leaf) => sum + BigInt(leaf.amount), 0n), BigInt(record.manifest.totalAmount));
  for (const leaf of leaves) {
    const payment = record.payments?.[leaf.recipient];
    assert(payment?.signature && payment.finalized === true && payment.balanceDeltaVerified === true,
      `Missing finalized paid receipt for ${leaf.recipient}.`);
    assert.equal(payment.amount, leaf.amount, 'Payment differs from its manifest allocation.');
    assert.equal(payment.amountReceived, leaf.amount, 'Payment credit differs from its allocation.');
  }
}

// Read only. A paid ledger flag alone never proves a recipient received funds.
export async function auditHolderSchedule({ connection, programId, authority, schedule }) {
  assert.equal(schedule.kind, 'holder'); assert.equal(schedule.status, 'paid');
  assertPaidManifestCoverage(schedule);
  const program = new PublicKey(programId), manifest = schedule.manifest;
  const { vault, cycle } = rewardAddresses({ programId, authority, mint: schedule.mint, cycleId: manifest.cycleId });
  assert.equal(schedule.cycle, String(cycle), 'Stored cycle PDA differs.');
  const account = await connection.getAccountInfo(cycle, 'finalized'), saved = parseCycleFields(account);
  assert(account?.owner.equals(program) && saved, 'Finalized reward cycle is unavailable.');
  for (const [name, expected] of Object.entries({ vault: String(vault), cycleId: manifest.cycleId, root: manifest.root,
    asset: manifest.asset, totalAmount: manifest.totalAmount, leafCount: manifest.leaves.length,
    cutoffAt: schedule.cutoffAt, payoutAt: schedule.payoutAt })) assert.equal(saved[name], expected, `Frozen cycle ${name} differs.`);
  assert.equal(saved.distributedAmount, manifest.totalAmount, 'Paid cycle is not fully distributed.');
  const payments = [];
  for (const leaf of manifest.leaves) {
    const payment = schedule.payments[leaf.recipient];
    if (saved.bitmap) assert(bitmapPaid(saved.bitmap, leaf.index), 'Recipient bitmap bit is not paid.');
    const tx = await connection.getTransaction(payment.signature, { commitment: 'finalized', maxSupportedTransactionVersion: 1 });
    assert(tx?.transaction?.signatures?.includes(payment.signature), 'Payout transaction identity differs.');
    assert(tx.meta?.preBalances?.every(Number.isSafeInteger) && tx.meta?.postBalances?.every(Number.isSafeInteger)
      && Number.isSafeInteger(tx.meta?.fee), 'Payout balances must be exact safe integers.');
    const proof = rewardPayoutProof(tx, { program, cycle, vault, manifest, leaf, bitmap: Boolean(saved.bitmap) });
    assert(proof?.finalized && proof.balanceDeltaVerified && proof.signature === payment.signature, 'Recipient payout proof is unavailable or its credit differs.');
    payments.push({ recipient: leaf.recipient, amount: leaf.amount, signature: proof.signature, slot: proof.slot });
  }
  return { id: schedule.id, mint: schedule.mint, periodStart: schedule.periodStart, recipients: payments.length,
    amount: manifest.totalAmount, payments, frozenCycleVerified: true, recipientCreditsVerified: true, vaultDebitsVerified: true };
}

export async function auditRewardReceipts({ connection, programId, authority, state, ledger }) {
  // All reads use finalized commitment. Cache shared batch receipts once per audit.
  const transactions = new Map(), accounts = new Map();
  const cached = Object.create(connection);
  cached.getTransaction = (signature, options) => {
    if (!transactions.has(signature)) transactions.set(signature, connection.getTransaction(signature, options));
    return transactions.get(signature);
  };
  cached.getAccountInfo = (address, options) => {
    const key = String(address); if (!accounts.has(key)) accounts.set(key, connection.getAccountInfo(address, options));
    return accounts.get(key);
  };
  const holder = [], holderUnverified = [];
  for (const schedule of Object.values(ledger.schedules || {}).filter(row => row.kind === 'holder' && row.status === 'paid')) {
    try { holder.push(await auditHolderSchedule({ connection: cached, programId, authority, schedule })); }
    catch (error) { holderUnverified.push({ id: schedule.id, reason: String(error.message).slice(0, 240) }); }
  }
  let expectedDailyPayments = 0;
  for (const snapshot of Object.values(ledger.dailyBonusSnapshots || {})) {
    for (const payout of Object.values(snapshot.payouts || {}).filter(row => row.status === 'paid')) {
      assertPaidManifestCoverage(payout); expectedDailyPayments += payout.manifest.leaves.length;
    }
  }
  const selection = dailyPaymentCandidates(ledger, 'devnet');
  const daily = await dailyPaymentHistory({ connection: cached, state, selection, cluster: 'devnet' });
  const dailyVerified = expectedDailyPayments > 0 && selection.checked >= expectedDailyPayments && daily.unavailable === 0;
  return { checkedAt: new Date().toISOString(), scope: 'Read-only finalized holder and daily-bonus receipt audit',
    holder: { status: holder.length > 0 && !holderUnverified.length ? 'verified' : 'unverified', schedules: holder, unavailable: holderUnverified },
    dailyBonus: { status: dailyVerified ? 'verified' : 'unverified', expectedPaidRecords: expectedDailyPayments,
      checkedRecords: daily.checked, unavailable: daily.unavailable, verifiedPayments: daily.rows,
      note: 'Rebuilds recorded ranking/allocation snapshots and validates source attribution, on-chain cycles, Merkle leaves, vault debits and recipient credits. Live worker restart is not exercised.' },
    transactionsSigned: 0, transactionsSubmitted: 0, uniqueTransactionsRead: transactions.size };
}
