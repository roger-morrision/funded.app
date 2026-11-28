import { defineFlow } from '../flow.mjs';
import { FLOW_BUDGETS_LAMPORTS } from '../budget.mjs';
import { apiCheck } from './common.mjs';

export default defineFlow({
  id: 'recovery', status: 'partial', needs: ['operator approval to restart a worker container'],
  budgetLamports: FLOW_BUDGETS_LAMPORTS.recovery,
  steps: ['Read the automatic reward status (no spend)',
    'MANUAL by design: restart a financial worker after a submission, then confirm it reconciles the same signature and sends no new payment. The driver never restarts containers.'],
  pre: async ctx => [await apiCheck(ctx, 'rewards-automatic', '/api/rewards/automatic', d => typeof d === 'object')],
  async run(ctx) {
    const r = await ctx.api.get('/api/rewards/automatic');
    if (!r.ok) throw new Error(`Automatic reward status returned HTTP ${r.status}.`);
    return { observed: true };
  },
  async verify() { return { note: 'Observation only; restart, timeout and duplicate-event recovery are not exercised.' }; },
});
