import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck } from './common.mjs';

export default defineFlow({
  id: 'daily-bonus', status: 'partial', needs: ['a completed UTC day with creator, referral and trader activity'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS['daily-bonus'],
  steps: ['Read the automatic reward status (no spend) and confirm the worker reports ready',
    'NOT automated: cutoff evidence, per-ranking allocations, recipient credits, duplicate rejection and restart reconciliation. Use scripts/verify-devnet-financial-records.mjs and docs/daily-bonus-policy.md.'],
  pre: async ctx => [await apiCheck(ctx, 'rewards-automatic', '/api/rewards/automatic', d => typeof d === 'object')],
  async run(ctx) {
    const r = await ctx.api.get('/api/rewards/automatic');
    if (!r.ok) throw new Error(`Automatic reward status returned HTTP ${r.status}.`);
    return { keys: Object.keys(r.data || {}) };
  },
  async verify(_ctx, result) { return { observedKeys: result.keys, note: 'Status endpoint reachable only; bonus payouts not verified.' }; },
});
