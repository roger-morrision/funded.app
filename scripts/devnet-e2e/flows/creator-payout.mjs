import { defineFlow, FlowBlockedError } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { pollUntil } from '../poll.mjs';
import { assertPaidWithinAllocation, feeActivity, indexedFeeActivity, receiverRows, targetMint } from './common.mjs';
import { postRetry, referralSession } from './feature-support.mjs';
import { recipientClaim, verifyRecipientTransfer } from '../recipient-claim.mjs';

const LAUNCH_FLOWS = ['launch-standard', 'developer-unlock', 'launch-promotion'];
const payoutPath = (mint, signature) => `/api/tokens/${encodeURIComponent(mint)}/v3-creator-wallet-payout/${encodeURIComponent(signature)}`;

export default defineFlow({
  id: 'creator-payout', status: 'complete', needs: ['settled mint launched in this invocation (creator keypair in memory)'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['creator-payout'],
  steps: ['Wait until fee-activity shows the creator allocation for each settled collection (no spend)',
    'Check a payout request without a wallet session is refused (401)',
    'Sign a wallet session with the throwaway creator and request the payout of each settled collection',
    'Verify the finalized proof pays exactly the allocation to the creator with a verified balance delta',
    'Repeat the request and verify it returns the same payment (no second transfer) and paid never exceeds allocated'],
  async run(ctx) {
    const mint = targetMint(ctx), launch = ctx.state.launch;
    const creator = LAUNCH_FLOWS.map(id => ctx.wallets.get(`creator-${id}`)).find(key => key && key.publicKey.toBase58() === launch?.creator);
    if (!creator || launch.mint !== mint) throw new FlowBlockedError('Needs the creator keypair: launch the coin in this invocation (launch-standard, collect-and-settle, then creator-payout).');
    const activity = await indexedFeeActivity(ctx, mint);
    const row = receiverRows(activity).creator;
    if (!row || BigInt(row.allocatedLamports || 0) <= 0n) throw new Error('No creator allocation yet; settle fees first.');
    const collections = (activity.collections || []).map(c => c.signature);
    if (!collections.length) throw new Error('No settled collection to pay.');
    const anonymous = (await postRetry(ctx, payoutPath(mint, collections[0]), {})).status;
    const { cookie } = await referralSession(ctx, creator);
    const proofs = [];
    for (const signature of collections) {
      const proof = await recipientClaim(ctx,{path:payoutPath(mint,signature),wallet:creator,cookie,
        identity:{mint,recipient:launch.creator,collectionSignature:signature}});
      if (proof.recipient !== launch.creator || proof.mint !== mint || proof.collectionSignature !== signature) throw new Error(`Payout proof identity differs: ${JSON.stringify(proof).slice(0, 240)}`);
      proofs.push(proof);
    }
    const replay = await postRetry(ctx, payoutPath(mint, collections[0]), {}, { cookie, timeout: 120_000 });
    return { mint, creator: launch.creator, allocated: row.allocatedLamports, anonymous, proofs,
      replay: { status: replay.status, signature: replay.data?.signature ?? null } };
  },
  async verify(ctx, r) {
    if (r.anonymous !== 401) throw new Error(`A payout without a wallet session expected 401, got ${r.anonymous}.`);
    for (const proof of r.proofs) if (!['finalized', 'verification-pending'].includes(proof.status) || !proof.signature) throw new Error(`Payout not sent: ${JSON.stringify(proof).slice(0, 240)}`);
    if (r.replay.status === 200 && r.replay.signature !== r.proofs[0].signature) throw new Error('A repeated request produced a different payment.');
    if (r.replay.status !== 200) throw new Error(`Repeated request returned HTTP ${r.replay.status}; the original payment was not verified.`);
    for (const proof of r.proofs) await verifyRecipientTransfer(ctx,proof);
    const paid = await pollUntil(ctx, async () => {
      const activity = await feeActivity(ctx, r.mint);
      assertPaidWithinAllocation(activity);
      const row = receiverRows(activity).creator;
      return BigInt(row.confirmedPaidLamports || 0) === BigInt(row.allocatedLamports)
        ? { done: true, value: row } : { done: false, info: { allocated: row.allocatedLamports, paid: row.confirmedPaidLamports } };
    }, { label: 'creator payout confirmation' });
    return { mint: r.mint, creator: r.creator, allocated: paid.allocatedLamports, paid: paid.confirmedPaidLamports,
      payments: r.proofs.map(p => ({ signature: p.signature, amount: p.amount, status: p.status, balanceDeltaVerified: p.balanceDeltaVerified ?? null })),
      anonymousStatus: r.anonymous, replay: r.replay };
  },
});
