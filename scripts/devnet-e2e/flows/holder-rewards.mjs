import { defineFlow, FlowScheduledError } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck, assertPaidWithinAllocation, feeActivity, receiverRows, targetMint } from './common.mjs';

export default defineFlow({
  id: 'holder-rewards', status: 'partial', needs: ['settled mint with holders (run collect-and-settle)', 'holder-indexer healthy'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['holder-rewards'],
  steps: ['Read fee-activity for the mint (no spend)', 'Check a holders allocation exists and paid never exceeds it',
    'If unpaid, report scheduled: the holder period is 5 minutes in fast-test mode and payout needs finalized holder history',
    'NOT automated: end-user recipient proof checks; use scripts/verify-devnet-community-records.mjs for community, and recipient credit checks by hand'],
  pre: async ctx => [await apiCheck(ctx, 'rewards-automatic', '/api/rewards/automatic', () => true)],
  async run(ctx) { return { mint: targetMint(ctx) }; },
  async verify(ctx, { mint }) {
    const activity = await feeActivity(ctx, mint);
    const holders = receiverRows(activity).holders;
    if (!holders || BigInt(holders.allocatedLamports || 0) <= 0n) throw new Error('No holder allocation yet; settle fees first.');
    assertPaidWithinAllocation(activity);
    if (BigInt(holders.confirmedPaidLamports || 0) < BigInt(holders.allocatedLamports))
      throw new FlowScheduledError('Holder payout not complete yet; re-check after the next holder period.', null, { mint, allocated: holders.allocatedLamports, paid: holders.confirmedPaidLamports });
    return { mint, allocated: holders.allocatedLamports, paid: holders.confirmedPaidLamports };
  },
});
