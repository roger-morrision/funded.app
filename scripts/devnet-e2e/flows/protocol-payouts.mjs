import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { assertPaidWithinAllocation, feeActivity, receiverRows, sumAllocated, sumCollected, targetMint } from './common.mjs';

const REQUIRED = ['operations', 'referral-1', 'referral-2', 'referral-3', 'community', 'buyback'];

export default defineFlow({
  id: 'protocol-payouts', status: 'partial', needs: ['settled mint (run collect-and-settle) or FUNDED_E2E_MINT'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['protocol-payouts'],
  steps: ['Read public fee-activity for the mint (no spend)', 'Check operations, 3 referral levels, community and buyback allocations exist',
    'Check allocations sum to collections and no receiver is paid above its allocation',
    'NOT automated: triggering referral claims needs referrer wallet sessions; run scripts/verify-devnet-acceptance-payouts.mjs in the app container for payout receipts'],
  async run(ctx) { return { mint: targetMint(ctx) }; },
  async verify(ctx, { mint }) {
    const activity = await feeActivity(ctx, mint);
    const rows = receiverRows(activity);
    const missing = REQUIRED.filter(id => !rows[id]);
    if (missing.length) throw new Error(`Missing receivers: ${missing.join(', ')}`);
    assertPaidWithinAllocation(activity);
    // Display receivers omit the agency category and router rounding dust (under 8 lamports per collection).
    const agency = (activity.overview?.collections || []).reduce((total, row) => total + BigInt(row.allocationPlan?.agency?.amountLamports || 0), 0n);
    const dust = sumCollected(activity) - sumAllocated(activity) - agency;
    if (dust < 0n || dust >= 8n * BigInt(Math.max(1, activity.collections?.length || 1))) throw new Error('Allocations do not reconcile to collections.');
    return { mint, allocated: String(sumAllocated(activity)), agencyLamports: String(agency), routerRoundingDustLamports: String(dust), receivers: REQUIRED.map(id => ({ id, allocated: rows[id].allocatedLamports, paid: rows[id].confirmedPaidLamports })) };
  },
});
