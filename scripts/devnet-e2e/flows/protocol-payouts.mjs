import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { assertPaidWithinAllocation, feeActivity, indexedFeeActivity, receiverRows, targetMint } from './common.mjs';
import {verifyNativeAgencySettlements} from '../settlement-reconciliation.mjs';

const REQUIRED = ['operations', 'referral-1', 'referral-2', 'referral-3', 'community', 'buyback'];

export default defineFlow({
  id: 'protocol-payouts', status: 'partial', needs: ['settled mint (run collect-and-settle) or FUNDED_E2E_MINT'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['protocol-payouts'],
  steps: ['Read public fee-activity for the mint (no spend)', 'Check operations, 3 referral levels, community and buyback allocations exist',
    'Check allocations sum to collections and no receiver is paid above its allocation',
    'Three-level wallet-signed referral claims are automated by referral-lifecycle; stored operations/community receipts are independently checked by verify-devnet-remaining-financial-receipts.mjs'],
  async run(ctx) { return { mint: targetMint(ctx) }; },
  async verify(ctx, { mint }) {
    const activity = await indexedFeeActivity(ctx, mint);
    const rows = receiverRows(activity);
    const missing = REQUIRED.filter(id => !rows[id]);
    if (missing.length) throw new Error(`Missing receivers: ${missing.join(', ')}`);
    assertPaidWithinAllocation(activity);
    const reconciliation=await verifyNativeAgencySettlements({connection:ctx.chain.connection,programId:ctx.config.programId,mint,creatorWallet:activity.overview.creatorWallet,collections:activity.collections});
    return { mint, ...reconciliation, receivers: REQUIRED.map(id => ({ id, allocated: rows[id].allocatedLamports, paid: rows[id].confirmedPaidLamports })) };
  },
});
