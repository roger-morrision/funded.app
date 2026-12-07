import { defineFlow, FlowBlockedError } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { pollUntil } from '../poll.mjs';
import { apiCheck } from './common.mjs';

// Every payment of a paid source must be balance-verified; returns the paid source rows.
export function paidSources(snapshots, mint) {
  return snapshots.flatMap(snap => (snap.sources || [])
    .filter(source => source.status === 'paid' && (!mint || source.mint === mint))
    .map(source => ({ day: snap.day, mint: source.mint, payments: Object.values(source.payments || {}) })));
}

export default defineFlow({
  id: 'daily-bonus', status: 'partial', needs: ['a completed UTC day (or Devnet QA window) with creator, referral and trader activity'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['daily-bonus'],
  steps: ['Read the automatic reward status (no spend) and confirm the worker reports ready',
    'Read /api/daily-bonus: require payoutEnabled and a non-blocked worker (blocked otherwise)',
    'Poll (read-only, FUNDED_E2E_POLL_TIMEOUT_MS) until a snapshot source (for the target mint when known) is paid with every payment balance-verified; scheduled on timeout',
    'There is no user claim: the bonus is paid by the server worker, so no wallet session is needed or created',
    'Recorded ranking/allocation replay, frozen cycles and recipient credits are automated separately by verify-devnet-reward-receipts.mjs',
    'Not exercised here: a fresh future UTC cutoff, duplicate-event injection or live worker-restart reconciliation'],
  pre: async ctx => [await apiCheck(ctx, 'rewards-automatic', '/api/rewards/automatic', d => typeof d === 'object')],
  async run(ctx) {
    const r = await ctx.api.get('/api/rewards/automatic');
    if (!r.ok) throw new Error(`Automatic reward status returned HTTP ${r.status}.`);
    return { keys: Object.keys(r.data || {}), mint: ctx.state.launch?.mint || ctx.env.FUNDED_E2E_MINT || null };
  },
  async verify(ctx, result) {
    return pollUntil(ctx, async () => {
      const r = await ctx.api.get('/api/daily-bonus');
      if (!r.ok) throw new Error(`Daily bonus status returned HTTP ${r.status}.`);
      const data = r.data || {};
      if (data.payoutEnabled !== true) throw new FlowBlockedError('Daily bonus payout is disabled on this server (FUNDED_DAILY_BONUS_PAYOUT_ENABLED).');
      const worker = data.worker?.status;
      if (['blocked', 'unavailable'].includes(worker)) throw new FlowBlockedError(`Daily bonus worker ${worker}: ${data.worker.reason || 'no reason reported'}`);
      const snapshots = data.snapshots || [];
      const recon = snapshots.find(snap => snap.status === 'reconciliation-required' && (!result.mint || (snap.sources || []).some(s => s.mint === result.mint)));
      if (recon) throw new FlowBlockedError(`Snapshot ${recon.day} needs admin reconciliation: ${recon.reason || 'no reason reported'}`);
      const paid = paidSources(snapshots, result.mint);
      const info = { worker, snapshots: snapshots.length, mint: result.mint, sourceStatuses: snapshots.flatMap(s => (s.sources || []).map(x => x.status)) };
      const good = paid.filter(row => row.payments.length > 0 && row.payments.every(p => p.finalized === true && p.balanceDeltaVerified === true));
      if (!good.length) return { done: false, info };
      return { done: true, value: { observedKeys: result.keys, paidSources: good.map(row => ({ day: row.day, mint: row.mint, payments: row.payments.length })),
        note: 'Public paid records observed. Run verify-devnet-reward-receipts.mjs for independent recorded-ranking, allocation and recipient proofs; live fault injection is not exercised.' } };
    }, { label: 'Daily bonus payout' });
  },
});
