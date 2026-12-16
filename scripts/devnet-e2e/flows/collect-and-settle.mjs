import { defineFlow, FlowScheduledError } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { feeActivity, sumAllocated, assertPaidWithinAllocation, targetMint, hasEnv } from './common.mjs';
import {verifyNativeAgencySettlements} from '../settlement-reconciliation.mjs';

const POLL_MS = 20_000;
const POLL_ATTEMPTS = 3;

export default defineFlow({
  id: 'collect-and-settle', status: 'complete', needs: ['FUNDED_E2E_API_TOKEN_FILE', 'traded mint'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['collect-and-settle'],
  steps: ['POST /api/keeper/collect for the mint', 'Confirm the collection finalized on chain',
    'Poll public fee-activity at most 60s for the automatic settlement', 'Verify finalized native collections, all eight on-chain category budgets and router rounding dust'],
  pre: async ctx => [hasEnv(ctx, 'FUNDED_E2E_API_TOKEN_FILE')],
  async run(ctx) {
    const mint = targetMint(ctx);
    const r = await ctx.api.post('/api/keeper/collect', { mint }, { auth: true, timeout: 240_000 });
    let collection = r.ok && r.data.status === 'collected' && r.data.onchainVerified === true && Number(r.data.collectedLamports) > 0
      ? { signature: r.data.signature, collectedLamports: r.data.collectedLamports } : null;
    if (!collection) {
      // The automatic fee collector may already have collected this mint's fees.
      // Verify that collection instead of requiring a second one: a 409 names the
      // collection still awaiting settlement; otherwise take the newest recorded one.
      const recorded = (await feeActivity(ctx, mint)).collections || [];
      const pending = r.status === 409 && /^awaiting-(?:automatic|creator)-settlement$/.test(r.data?.status || '') && r.data.collectionSignature;
      const latest = pending ? recorded.find(c => c.signature === pending) || { signature: pending, collectedLamports: null }
        : recorded.filter(c => Number(c.collectedLamports) > 0).at(-1);
      if (!latest) throw new Error(`Collection did not produce verified fees (HTTP ${r.status}, ${r.data?.status}).`);
      collection = { signature: latest.signature, collectedLamports: latest.collectedLamports };
    }
    const status = await ctx.chain.connection.getSignatureStatus(collection.signature, { searchTransactionHistory: true });
    if (status.value?.confirmationStatus !== 'finalized' || status.value.err) throw new Error('Collection is not finalized.');
    return { mint, signature: collection.signature, collected: collection.collectedLamports == null ? null : BigInt(collection.collectedLamports) };
  },
  async verify(ctx, r) {
    let activity,reconciliation;
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
      activity = await feeActivity(ctx, r.mint);
      assertPaidWithinAllocation(activity);
      try {
        reconciliation=await verifyNativeAgencySettlements({connection:ctx.chain.connection,programId:ctx.config.programId,mint:r.mint,creatorWallet:activity.overview.creatorWallet,collections:activity.collections});
        break;
      } catch(error) { if(error.code!=='SETTLEMENT_PENDING')throw error; }
      if (attempt < POLL_ATTEMPTS - 1) await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
    if (!reconciliation) throw new FlowScheduledError('Settlement not finalized yet; re-check later.');
    return {signature:r.signature,...reconciliation,displayReceiverAllocatedLamports:String(sumAllocated(activity))};
  },
});
