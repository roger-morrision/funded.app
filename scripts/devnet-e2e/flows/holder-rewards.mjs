import { defineFlow, FlowBlockedError } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { pollUntil } from '../poll.mjs';
import { apiCheck, assertPaidWithinAllocation, feeActivity, receiverRows, targetMint } from './common.mjs';

// Holder schedules for this mint from the public automatic-reward status (read-only).
export async function holderSchedules(ctx, mint) {
  const r = await ctx.api.get(`/api/rewards/automatic?mint=${encodeURIComponent(mint)}`);
  if (!r.ok) throw new Error(`Automatic reward status returned HTTP ${r.status}.`);
  return (r.data?.schedules || []).filter(row => row.mint === mint && row.kind === 'holder');
}

export default defineFlow({
  id: 'holder-rewards', status: 'partial', needs: ['settled mint with holders (run collect-and-settle)', 'holder-indexer healthy'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['holder-rewards'],
  steps: ['Read fee-activity for the mint (no spend)', 'Check a holders allocation exists and paid never exceeds it',
    'Poll (read-only, FUNDED_E2E_POLL_TIMEOUT_MS, default 12 min) until holder paid equals allocated, then require a paid holder schedule whose paidCount equals recipientCount',
    'Report scheduled if the period still has not paid out at the deadline; blocked if the schedule is blocked',
    'Historical schedules and exact recipient credits are automated separately by export-devnet-reward-audit.mjs + verify-devnet-reward-receipts.mjs; this public observer sees only the newest 20 schedules'],
  pre: async ctx => [await apiCheck(ctx, 'rewards-automatic', '/api/rewards/automatic', () => true)],
  async run(ctx) { return { mint: targetMint(ctx) }; },
  async verify(ctx, { mint }) {
    return pollUntil(ctx, async () => {
      const activity = await feeActivity(ctx, mint);
      const holders = receiverRows(activity).holders;
      if (!holders || BigInt(holders.allocatedLamports || 0) <= 0n) throw new Error('No holder allocation yet; settle fees first.');
      assertPaidWithinAllocation(activity);
      const schedules = await holderSchedules(ctx, mint);
      const blocked = schedules.find(row => row.status === 'blocked');
      const info = { mint, allocated: holders.allocatedLamports, paid: holders.confirmedPaidLamports,
        schedules: schedules.map(row => ({ status: row.status, paidCount: row.paidCount, recipientCount: row.recipientCount, payoutAt: row.payoutAt, reason: row.reason })) };
      if (blocked && BigInt(holders.confirmedPaidLamports || 0) < BigInt(holders.allocatedLamports))
        throw new FlowBlockedError(`Holder schedule blocked: ${blocked.reason || 'no reason reported'}`);
      if (BigInt(holders.confirmedPaidLamports || 0) < BigInt(holders.allocatedLamports)) return { done: false, info };
      const paid = schedules.find(row => row.status === 'paid' && row.recipientCount > 0 && row.paidCount === row.recipientCount);
      if (!paid) return { done: false, info };
      return { done: true, value: { mint, allocated: holders.allocatedLamports, paid: holders.confirmedPaidLamports,
        schedule: { periodStart: paid.periodStart, recipients: paid.recipientCount, total: paid.totalAmount },
        note: 'Allocation fully funded and a paid schedule observed. Use verify-devnet-reward-receipts.mjs for independent per-recipient proofs and historical schedules.' } };
    }, { label: 'Holder payout' });
  },
});
