import { defineFlow, FlowScheduledError } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { assertPaidWithinAllocation, feeActivity, indexedFeeActivity, receiverRows, targetMint } from './common.mjs';

export default defineFlow({
  id: 'creator-payout', status: 'partial', needs: ['settled mint', 'creator signed wallet session (not automated)'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['creator-payout'],
  steps: ['Read fee-activity for the mint (no spend)', 'Check the creator allocation exists and paid never exceeds it (no double transfer)',
    'NOT automated: requesting the payout needs the creator wallet session; the 24 Nov run used a signed session and HTTP 200. Replay is not exercised.'],
  async run(ctx) { return { mint: targetMint(ctx) }; },
  async verify(ctx, { mint }) {
    const activity = await indexedFeeActivity(ctx, mint);
    const creator = receiverRows(activity).creator;
    if (!creator || BigInt(creator.allocatedLamports || 0) <= 0n) throw new Error('No creator allocation yet; settle fees first.');
    assertPaidWithinAllocation(activity);
    if (BigInt(creator.confirmedPaidLamports || 0) === 0n)
      throw new FlowScheduledError('Creator payout not requested yet; it needs the creator wallet session.', null, { mint, allocated: creator.allocatedLamports });
    return { mint, allocated: creator.allocatedLamports, paid: creator.confirmedPaidLamports };
  },
});
