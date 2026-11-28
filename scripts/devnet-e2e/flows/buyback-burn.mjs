import { defineFlow, FlowScheduledError } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck, assertPaidWithinAllocation, feeActivity, receiverRows, targetMint } from './common.mjs';

export default defineFlow({
  id: 'buyback-burn', status: 'partial', needs: ['settled mint with buyback allocation', 'buyback and price-signer workers healthy'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['buyback-burn'],
  steps: ['Read fee-activity for the mint (no spend)', 'Check a buyback allocation exists and spend never exceeds it',
    'If nothing is spent yet, report scheduled: the worker executes within its tick once the vault budget and price review pass',
    'NOT automated: independent receipt proof. Run scripts/verify-devnet-financial-records.mjs in the app container (node scripts/... with MSYS_NO_PATHCONV=1).',
    'NOT covered: pre- vs post-migration pool variants, replay rejection, worker-restart reconciliation'],
  pre: async ctx => [await apiCheck(ctx, 'rewards-automatic', '/api/rewards/automatic', () => true)],
  async run(ctx) { return { mint: targetMint(ctx) }; },
  async verify(ctx, { mint }) {
    const activity = await feeActivity(ctx, mint);
    const buyback = receiverRows(activity).buyback;
    if (!buyback || BigInt(buyback.allocatedLamports || 0) <= 0n) throw new Error('No buyback allocation yet; settle fees first.');
    assertPaidWithinAllocation(activity);
    if (BigInt(buyback.confirmedPaidLamports || 0) === 0n)
      throw new FlowScheduledError('Buyback not executed yet; re-check after the worker tick.', null, { mint, allocated: buyback.allocatedLamports });
    return { mint, allocated: buyback.allocatedLamports, spent: buyback.confirmedPaidLamports };
  },
});
